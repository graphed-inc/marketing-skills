import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { projectRoot } from "../config";
import { adGroupWriteOffVerdict, adPauseVerdict, getAdTests, type AdGroupTest } from "./adtests";
import { listChanges } from "./changes";
import { createAdsClient, type AdsClient } from "./client";
import { loadClientConfig } from "./config";
import { listRuns } from "./store";
import { campaignId, fallbackActive, normKey, primaryActions, testingActions, writesEnabled, type ClientConfig } from "./types";
import { quoteNumericId } from "./warehouse";

// Answers "which keywords are in play and what changes are being made?" One read-only, LIVE (Ads API) picture of the
// two agent campaigns for the #gagent Overview: every keyword per ad group
// with the search terms it matched, where each term stands against the
// promote / negate bars, the Winners roster, negatives, and one timeline that
// merges agent runs, agent changes and the hand-applied change files.

type Num = string | number | undefined;
type Row = {
  campaign?: {
    id?: string;
    name?: string;
    status?: string;
    servingStatus?: string;
    biddingStrategyType?: string;
    targetImpressionShare?: { location?: string; locationFractionMicros?: Num; cpcBidCeilingMicros?: Num };
  };
  campaignBudget?: { amountMicros?: Num };
  adGroup?: { id?: string; name?: string; status?: string };
  adGroupCriterion?: {
    criterionId?: string;
    status?: string;
    negative?: boolean;
    systemServingStatus?: string;
    approvalStatus?: string;
    keyword?: { text?: string; matchType?: string };
    qualityInfo?: { qualityScore?: number };
  };
  campaignCriterion?: { criterionId?: string; keyword?: { text?: string; matchType?: string } };
  sharedSet?: { name?: string; memberCount?: Num; type?: string };
  searchTermView?: { searchTerm?: string; status?: string };
  segments?: { date?: string; conversionActionName?: string; keyword?: { info?: { text?: string; matchType?: string } } };
  metrics?: { impressions?: Num; clicks?: Num; costMicros?: Num; conversions?: Num; allConversions?: Num };
};

type Role = "testing" | "winners";
type Stats = { impressions: number; clicks: number; cost: number; conversions: number; plg: number };
const zero = (): Stats => ({ impressions: 0, clicks: 0, cost: 0, conversions: 0, plg: 0 });
const n = (v: Num) => Number(v ?? 0) || 0;
function addMetrics(s: Stats, m: Row["metrics"]) {
  s.impressions += n(m?.impressions);
  s.clicks += n(m?.clicks);
  s.cost += n(m?.costMicros) / 1e6;
  s.conversions += n(m?.conversions);
}
const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

export type TermVerdict =
  | { kind: "promoted"; label: string }
  | { kind: "promote"; label: string }
  | { kind: "plg"; label: string }
  | { kind: "waste"; label: string }
  | { kind: "watch"; label: string; progress: number };

/** Where one Testers search term stands against the agent's promote / negate bars. */
export function termVerdict(
  client: ClientConfig,
  t: Stats,
  promoted: Set<string>,
  term: string,
): TermVerdict {
  const th = client.thresholds;
  if (promoted.has(normKey(term))) return { kind: "promoted", label: "In Winners" };
  if (t.conversions >= th.min_conversions) {
    const cpa = t.cost / t.conversions;
    return cpa <= th.target_cpa
      ? { kind: "promote", label: `Meets the promotion bar (CPA $${cpa.toFixed(0)})` }
      : { kind: "watch", label: `Converts, but CPA $${cpa.toFixed(0)} > $${th.target_cpa}`, progress: 1 };
  }
  if (t.plg > 0) {
    const need = client.signals.fallback_min_conversions;
    return { kind: "plg", label: `${t.plg} PLG signup${t.plg === 1 ? "" : "s"}${t.plg < need ? ` (fallback needs ${need})` : ""}` };
  }
  if (t.cost >= th.waste_min_spend) return { kind: "waste", label: `$${t.cost.toFixed(0)}, 0 conv: over the $${th.waste_min_spend} negative floor` };
  return {
    kind: "watch",
    label: `$${t.cost.toFixed(0)} of $${th.waste_min_spend} before a negative is considered`,
    progress: Math.min(1, t.cost / th.waste_min_spend),
  };
}

/** Hand-applied change files (src/gads_adjust.js) → timeline entries. */
function manualChanges() {
  const dir = resolve(projectRoot(), "clients/google-ads/adjustments");
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}_.+\.json$/.test(f));
  } catch {
    return [];
  }
  return files.map((file) => {
    const d = JSON.parse(readFileSync(resolve(dir, file), "utf8")) as Record<string, unknown>;
    const parts: string[] = [];
    const freed = (d.remove_campaign_negatives as unknown[] | undefined)?.length ?? 0;
    if (freed) parts.push(`freed ${freed} campaign negative${freed === 1 ? "" : "s"}`);
    const add = (d.add_keywords as Record<string, string[]> | undefined) ?? {};
    const kws = Object.values(add).flat().length;
    if (kws) parts.push(`added ${kws} keyword${kws === 1 ? "" : "s"} to ${Object.keys(add).join(", ")}`);
    const agn = d.add_ad_group_negatives as { terms?: string[] } | undefined;
    if (agn?.terms?.length) parts.push(`added ad-group negatives ${agn.terms.join(", ")}`);
    for (const g of (d.create_ad_groups as { name: string; keywords?: string[] }[] | undefined) ?? []) {
      parts.push(`created ad group "${g.name}" (${g.keywords?.length ?? 0} keywords)`);
    }
    const doc = String(d._doc ?? "");
    return {
      date: file.slice(0, 10),
      file,
      summary: parts.length ? parts.join("; ") : "manual change",
      why: doc.split(/(?<=\.)\s/)[0] ?? doc,
    };
  });
}

function reportHeadline(report: string | null): string | null {
  if (!report) return null;
  // Reports open with "## Title — date" then either "**Headline:** …" or a
  // first paragraph; older runs have no title at all.
  const m = report.match(/\*\*Headline:\*\*\s*(.+)/);
  const line = m?.[1] ?? report.split("\n").map((x) => x.trim()).find((x) => x && !x.startsWith("#") && !x.startsWith("|")) ?? null;
  if (!line) return null;
  const clean = line.replace(/\*\*|`/g, "").replace(/\*([^*]+)\*/g, "$1").trim();
  if (clean.length <= 280) return clean;
  const cut = clean.slice(0, 280);
  return cut.slice(0, Math.max(cut.lastIndexOf(". ") + 1, cut.lastIndexOf(" "))) + " …";
}

function reportWatching(report: string | null): string[] {
  if (!report) return [];
  const m = report.match(/\*\*Watching:?\*\*:?\s*\n([\s\S]*?)(\n\s*\n|$)/);
  if (!m) return [];
  return m[1]
    .split("\n")
    .map((l) => l.replace(/^\s*[-*]\s*/, "").replace(/\*\*/g, "").replace(/`/g, "").trim())
    .filter(Boolean)
    .slice(0, 6);
}

export async function programData(input: { days?: number; since?: string } = {}) {
  const client = loadClientConfig();
  const ids = { testing: campaignId(client, "testing"), winners: campaignId(client, "winners") };
  const resumed = client.agent.resumed_on ?? null;
  // since=restart → the day Testers was last re-enabled (the digest's spend-checkpoint window).
  const since = input.since === "restart" ? (resumed ?? client.digest?.since) : input.since;
  const start = since && /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : isoDaysAgo(Math.min(Math.max(input.days ?? 30, 1), 90));
  const end = isoDaysAgo(0);
  const window = { start, end, days: Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1, resumedOn: resumed };

  const base = {
    client: {
      testingName: client.campaigns.testing_campaign_name,
      winnersName: client.campaigns.winners_campaign_name,
      writesEnabled: writesEnabled(client),
      paused: client.agent.paused ?? null,
      thresholds: client.thresholds,
      winnersGuardrails: client.winners_guardrails,
      writeOff: { spend: client.ad_tests.group_writeoff_spend, days: client.ad_tests.group_writeoff_days },
      budgetCap: client.budget.max_total_daily_budget,
      primaryActions: primaryActions(client),
      testingActions: testingActions(client),
      fallbackAction: client.signals.fallback_action,
      fallbackActive: fallbackActive(client),
      checkpoint: client.digest ? { since: client.digest.since, spend: client.digest.checkpoint_spend } : null,
      protectedNegatives: client.protected_negatives?.terms ?? [],
    },
    window,
  };

  const [timeline, adsClient] = await Promise.all([
    buildTimeline(client).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e), days: [] })),
    createAdsClient(client, 150),
  ]);
  if (!adsClient || !ids.testing) {
    return { ...base, available: false, reason: !adsClient ? "ads_credentials_missing" : "campaigns_not_configured", timeline };
  }
  const ads: AdsClient = adsClient;

  const errors: string[] = [];
  const safe = async <T>(label: string, q: Promise<T[]>): Promise<T[]> => {
    try {
      return await q;
    } catch (e) {
      errors.push(`${label}: ${e instanceof Error ? e.message.slice(0, 240) : String(e)}`);
      return [];
    }
  };
  const campIds = [ids.testing, ids.winners].filter(Boolean).map((id) => quoteNumericId(id as string, "campaign id"));
  const inCamps = `campaign.id IN (${campIds.join(", ")})`;
  const range = `segments.date BETWEEN '${start}' AND '${end}'`;
  const roleOf = (id: string | undefined): Role => (String(id) === ids.winners ? "winners" : "testing");
  const fallbackName = client.signals.fallback_action.toLowerCase();

  const [camps, daily, dailyConv, kwStruct, kwMetrics, kwConv, terms, termConv, campNegs, sharedSets, testsWindow, testsWriteOff, winnerTests] =
    await Promise.all([
      safe("campaigns", ads.search<Row>(`SELECT campaign.id, campaign.name, campaign.status, campaign.serving_status, campaign.bidding_strategy_type,
          campaign.target_impression_share.location, campaign.target_impression_share.location_fraction_micros,
          campaign.target_impression_share.cpc_bid_ceiling_micros, campaign_budget.amount_micros
        FROM campaign WHERE ${inCamps}`)),
      safe("daily", ads.search<Row>(`SELECT campaign.id, segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
        FROM campaign WHERE ${inCamps} AND ${range}`)),
      safe("daily conversions", ads.search<Row>(`SELECT campaign.id, segments.date, segments.conversion_action_name, metrics.all_conversions
        FROM campaign WHERE ${inCamps} AND ${range} AND metrics.all_conversions > 0`)),
      safe("keywords", ads.search<Row>(`SELECT campaign.id, ad_group.id, ad_group.name, ad_group.status, ad_group_criterion.criterion_id,
          ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group_criterion.negative,
          ad_group_criterion.system_serving_status, ad_group_criterion.approval_status, ad_group_criterion.quality_info.quality_score
        FROM ad_group_criterion WHERE ${inCamps} AND ad_group_criterion.type = 'KEYWORD'
          AND ad_group_criterion.status != 'REMOVED' AND ad_group.status != 'REMOVED'`)),
      safe("keyword metrics", ads.search<Row>(`SELECT ad_group.id, ad_group_criterion.criterion_id, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
        FROM keyword_view WHERE ${inCamps} AND ${range}`)),
      safe("keyword conversions", ads.search<Row>(`SELECT ad_group.id, ad_group_criterion.criterion_id, segments.conversion_action_name, metrics.all_conversions
        FROM keyword_view WHERE ${inCamps} AND ${range} AND metrics.all_conversions > 0`)),
      safe("search terms", ads.search<Row>(`SELECT campaign.id, ad_group.id, search_term_view.search_term, search_term_view.status,
          segments.keyword.info.text, segments.keyword.info.match_type,
          metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
        FROM search_term_view WHERE ${inCamps} AND ${range}`)),
      safe("search term conversions", ads.search<Row>(`SELECT campaign.id, ad_group.id, search_term_view.search_term, segments.conversion_action_name, metrics.all_conversions
        FROM search_term_view WHERE ${inCamps} AND ${range} AND metrics.all_conversions > 0`)),
      safe("campaign negatives", ads.search<Row>(`SELECT campaign.id, campaign_criterion.criterion_id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type
        FROM campaign_criterion WHERE ${inCamps} AND campaign_criterion.negative = TRUE AND campaign_criterion.type = 'KEYWORD'
          AND campaign_criterion.status != 'REMOVED'`)),
      safe("shared negative lists", ads.search<Row>(`SELECT campaign.id, shared_set.name, shared_set.member_count, shared_set.type
        FROM campaign_shared_set WHERE ${inCamps} AND campaign_shared_set.status = 'ENABLED'`)),
      safe("ad tests", getAdTests(ads, client, "testing", window.days)),
      safe("write-off window", getAdTests(ads, client, "testing", client.ad_tests.group_writeoff_days)),
      ids.winners ? safe("winners ads", getAdTests(ads, client, "winners", window.days)) : Promise.resolve([] as AdGroupTest[]),
    ]);

  // ---- campaigns + daily trend ----
  const campaigns: Record<Role, null | {
    id: string; name: string; status: string; servingStatus: string | null; bidding: string; budget: number | null;
    tis: { location: string | null; fraction: number | null; cpcCap: number | null } | null; totals: Stats;
  }> = { testing: null, winners: null };
  for (const r of camps) {
    const role = roleOf(r.campaign?.id);
    const tis = r.campaign?.targetImpressionShare;
    campaigns[role] = {
      id: String(r.campaign?.id ?? ""),
      name: r.campaign?.name ?? "",
      status: r.campaign?.status ?? "UNKNOWN",
      servingStatus: r.campaign?.servingStatus ?? null,
      bidding: r.campaign?.biddingStrategyType ?? "UNKNOWN",
      budget: r.campaignBudget?.amountMicros != null ? n(r.campaignBudget.amountMicros) / 1e6 : null,
      tis: tis ? { location: tis.location ?? null, fraction: tis.locationFractionMicros != null ? n(tis.locationFractionMicros) / 1e6 : null, cpcCap: tis.cpcBidCeilingMicros != null ? n(tis.cpcBidCeilingMicros) / 1e6 : null } : null,
      totals: zero(),
    };
  }
  const byDate = new Map<string, { date: string; testing: Stats; winners: Stats }>();
  const day = (d: string) => {
    let v = byDate.get(d);
    if (!v) byDate.set(d, (v = { date: d, testing: zero(), winners: zero() }));
    return v;
  };
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86_400_000) day(new Date(t).toISOString().slice(0, 10));
  for (const r of daily) {
    const role = roleOf(r.campaign?.id);
    addMetrics(day(r.segments?.date ?? end)[role], r.metrics);
    if (campaigns[role]) addMetrics(campaigns[role]!.totals, r.metrics);
  }
  for (const r of dailyConv) {
    if ((r.segments?.conversionActionName ?? "").toLowerCase() !== fallbackName) continue;
    const role = roleOf(r.campaign?.id);
    const v = n(r.metrics?.allConversions);
    day(r.segments?.date ?? end)[role].plg += v;
    if (campaigns[role]) campaigns[role]!.totals.plg += v;
  }

  // ---- keywords (positives) + ad-group negatives ----
  type Kw = { criterionId: string; text: string; matchType: string; status: string; serving: string | null; approval: string | null; qualityScore: number | null; stats: Stats };
  type Group = {
    role: Role; adGroupId: string; name: string; status: string; keywords: Kw[]; negatives: { text: string; matchType: string }[];
    stats: Stats; terms: TermOut[]; ads: unknown[]; pages: string[]; writeOff: { ok: boolean; reason: string; spend: number } | null;
  };
  type TermOut = { term: string; role: Role; adGroupId: string; adGroupName: string; keyword: string | null; keywordMatch: string | null; status: string | null; stats: Stats; verdict: TermVerdict | null };
  const groups = new Map<string, Group>();
  const kwIndex = new Map<string, Kw>();
  for (const r of kwStruct) {
    const gid = String(r.adGroup?.id ?? "");
    if (!gid) continue;
    let g = groups.get(gid);
    if (!g) {
      g = { role: roleOf(r.campaign?.id), adGroupId: gid, name: r.adGroup?.name ?? gid, status: r.adGroup?.status ?? "UNKNOWN", keywords: [], negatives: [], stats: zero(), terms: [], ads: [], pages: [], writeOff: null };
      groups.set(gid, g);
    }
    const c = r.adGroupCriterion;
    const text = c?.keyword?.text;
    if (!c || !text) continue;
    if (c.negative) {
      g.negatives.push({ text, matchType: c.keyword?.matchType ?? "UNKNOWN" });
      continue;
    }
    const kw: Kw = {
      criterionId: String(c.criterionId ?? ""),
      text,
      matchType: c.keyword?.matchType ?? "UNKNOWN",
      status: c.status ?? "UNKNOWN",
      serving: c.systemServingStatus ?? null,
      approval: c.approvalStatus ?? null,
      qualityScore: c.qualityInfo?.qualityScore ?? null,
      stats: zero(),
    };
    g.keywords.push(kw);
    kwIndex.set(`${gid}~${kw.criterionId}`, kw);
  }
  for (const r of kwMetrics) {
    const kw = kwIndex.get(`${r.adGroup?.id}~${r.adGroupCriterion?.criterionId}`);
    if (kw) addMetrics(kw.stats, r.metrics);
  }
  for (const r of kwConv) {
    const kw = kwIndex.get(`${r.adGroup?.id}~${r.adGroupCriterion?.criterionId}`);
    if (kw && (r.segments?.conversionActionName ?? "").toLowerCase() === fallbackName) kw.stats.plg += n(r.metrics?.allConversions);
  }

  // ---- ads: landing pages, variants, write-off progress ----
  const writeOffGroups = testsWriteOff as AdGroupTest[];
  const enabledTesting = writeOffGroups.filter((g) => g.status === "ENABLED").length;
  for (const [role, list] of [["testing", testsWindow], ["winners", winnerTests]] as const) {
    for (const t of list as AdGroupTest[]) {
      const g = groups.get(t.adGroupId);
      if (!g) continue;
      g.ads = t.ads.map((a) => ({ ...a, pause: adPauseVerdict(client, t, a.adId) }));
      g.pages = [...new Set(t.ads.filter((a) => a.status === "ENABLED").map((a) => a.finalUrl).filter((u): u is string => !!u))];
      if (role === "testing") {
        const w = writeOffGroups.find((x) => x.adGroupId === t.adGroupId);
        g.writeOff = w ? { ...adGroupWriteOffVerdict(client, w, enabledTesting), spend: w.totals.cost } : null;
      }
    }
  }

  // ---- search terms ----
  const promoted = new Set<string>();
  for (const g of groups.values()) if (g.role === "winners") for (const k of g.keywords) promoted.add(normKey(k.text));
  const termMap = new Map<string, TermOut>();
  for (const r of terms) {
    const raw = r.searchTermView?.searchTerm;
    const gid = String(r.adGroup?.id ?? "");
    if (!raw || !gid) continue;
    const key = `${gid}~${normKey(raw)}`;
    let t = termMap.get(key);
    if (!t) {
      t = {
        term: normKey(raw), role: roleOf(r.campaign?.id), adGroupId: gid, adGroupName: groups.get(gid)?.name ?? gid,
        keyword: r.segments?.keyword?.info?.text ?? null, keywordMatch: r.segments?.keyword?.info?.matchType ?? null,
        status: r.searchTermView?.status ?? null, stats: zero(), verdict: null,
      };
      termMap.set(key, t);
    }
    addMetrics(t.stats, r.metrics);
  }
  for (const r of termConv) {
    const raw = r.searchTermView?.searchTerm;
    const t = raw ? termMap.get(`${r.adGroup?.id}~${normKey(raw)}`) : undefined;
    if (!t) continue;
    if ((r.segments?.conversionActionName ?? "").toLowerCase() === fallbackName) t.stats.plg += n(r.metrics?.allConversions);
  }
  const termList = [...termMap.values()];
  for (const t of termList) {
    if (t.role === "testing") t.verdict = termVerdict(client, t.stats, promoted, t.term);
    groups.get(t.adGroupId)?.terms.push(t);
  }
  const byCost = (a: { stats: Stats }, b: { stats: Stats }) => b.stats.conversions - a.stats.conversions || b.stats.plg - a.stats.plg || b.stats.cost - a.stats.cost || b.stats.clicks - a.stats.clicks;
  for (const g of groups.values()) {
    g.stats = g.keywords.reduce((s, k) => ({
      impressions: s.impressions + k.stats.impressions, clicks: s.clicks + k.stats.clicks, cost: s.cost + k.stats.cost,
      conversions: s.conversions + k.stats.conversions, plg: s.plg + k.stats.plg,
    }), zero());
    g.keywords.sort(byCost);
    g.terms.sort(byCost);
  }

  // ---- negatives ----
  const negatives: Record<Role, { text: string; matchType: string; protected: boolean }[]> = { testing: [], winners: [] };
  const protectedSet = new Set((client.protected_negatives?.terms ?? []).map(normKey));
  for (const r of campNegs) {
    const text = r.campaignCriterion?.keyword?.text;
    if (!text) continue;
    negatives[roleOf(r.campaign?.id)].push({ text, matchType: r.campaignCriterion?.keyword?.matchType ?? "UNKNOWN", protected: protectedSet.has(normKey(text)) });
  }
  const shared: Record<Role, { name: string; members: number }[]> = { testing: [], winners: [] };
  for (const r of sharedSets) {
    if (r.sharedSet?.type && r.sharedSet.type !== "NEGATIVE_KEYWORDS") continue;
    shared[roleOf(r.campaign?.id)].push({ name: r.sharedSet?.name ?? "", members: n(r.sharedSet?.memberCount) });
  }

  const all = [...groups.values()];
  const order = (a: Group, b: Group) => (a.status === "ENABLED" ? 0 : 1) - (b.status === "ENABLED" ? 0 : 1) || b.stats.cost - a.stats.cost;
  const testingGroups = all.filter((g) => g.role === "testing").sort(order);
  const winnersGroups = all.filter((g) => g.role === "winners").sort(order);
  const testingTerms = termList.filter((t) => t.role === "testing");

  return {
    ...base,
    available: true,
    errors,
    campaigns,
    daily: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    funnel: {
      keywords: testingGroups.reduce((s, g) => s + g.keywords.filter((k) => k.status === "ENABLED").length, 0),
      adGroups: testingGroups.filter((g) => g.status === "ENABLED").length,
      termsMatched: testingTerms.length,
      termsWithClicks: testingTerms.filter((t) => t.stats.clicks > 0).length,
      termsWithSignal: testingTerms.filter((t) => t.stats.conversions > 0 || t.stats.plg > 0).length,
      promotionReady: testingTerms.filter((t) => t.verdict?.kind === "promote").length,
      overWasteFloor: testingTerms.filter((t) => t.verdict?.kind === "waste").length,
      promoted: winnersGroups.length,
    },
    testing: { groups: testingGroups, negatives: negatives.testing, shared: shared.testing },
    winners: { groups: winnersGroups, negatives: negatives.winners, shared: shared.winners },
    terms: testingTerms.sort(byCost).slice(0, 300),
    timeline,
  };
}

/** Agent runs + the changes they made + hand-applied change files, newest day first. */
async function buildTimeline(client: ClientConfig) {
  const [runs, changes] = await Promise.all([listRuns(client.client_key, 30), listChanges(30)]);
  const etDay = (d: Date | string) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const days = new Map<string, { date: string; runs: unknown[]; changes: unknown[]; manual: unknown[] }>();
  const at = (date: string) => {
    let v = days.get(date);
    if (!v) days.set(date, (v = { date, runs: [], changes: [], manual: [] }));
    return v;
  };
  for (const r of runs) {
    at(etDay(r.started_at)).runs.push({
      id: r.id, startedAt: r.started_at, status: r.status, dryRun: r.dry_run,
      headline: reportHeadline(r.report), watching: reportWatching(r.report),
    });
  }
  for (const c of changes.changes) {
    at(etDay(c.createdAt)).changes.push({ id: c.id, runId: c.runId, tool: c.tool, createdAt: c.createdAt, state: c.state, summary: c.summary, reason: c.reason, canUndo: c.canUndo, canApprove: c.canApprove, undoneAt: c.undoneAt });
  }
  for (const m of manualChanges()) at(m.date).manual.push(m);
  return { blockedCount: changes.blockedCount, days: [...days.values()].sort((a, b) => b.date.localeCompare(a.date)) };
}
