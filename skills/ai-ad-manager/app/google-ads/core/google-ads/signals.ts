import { bestVariant, getAdTests } from "./adtests";
import type { AdsClient } from "./client";
import type { ClientConfig } from "./types";
import { campaignId, fallbackActive, goalActions, normKey, primaryActions } from "./types";
import { quoteNumericId } from "./warehouse";

// Conversion signals by ACTION and landing-page resolution for promotions.
//
// Why the Ads API and not the warehouse: the warehouse `conversions` column is
// the campaign's goal total (Testers → signals.testing_actions when set;
// Winners → the account goals, e.g. CRM qualified-lead uploads) and has
// no per-action breakdown. The fallback needs signals.fallback_action counts per
// search term, which only `search_term_view` segmented by conversion action
// (metrics.all_conversions, which includes non-goal actions) can give.

export type TermSignal = {
  term: string;
  adGroupId: string | null;
  clicks: number;
  cost: number;
  primary: number; // this campaign's goal actions (Testers: signals.testing_actions)
  fallback: number; // signals.fallback_action, when it is not already a goal action
  offline: number; // the account goals (e.g. CRM uploads) when not the campaign's goal
};

export type SignalsSnapshot = {
  lookbackDays: number;
  primaryAction: string;
  fallbackAction: string;
  totals: { clicks: number; cost: number; primary: number; fallback: number; offline: number };
  /** True when Testers has too few primary conversions to judge terms on. */
  primaryThin: boolean;
  avgCostPerFallback: number | null;
  avgFallbackRate: number | null;
  terms: TermSignal[];
};

type Row = {
  searchTermView?: { searchTerm?: string };
  adGroup?: { id?: string };
  segments?: { conversionActionName?: string };
  metrics?: { clicks?: string | number; costMicros?: string | number; allConversions?: string | number };
};

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

export async function getTermSignals(
  ads: Pick<AdsClient, "search">,
  client: ClientConfig,
  campaign: "testing" | "winners" = "testing",
): Promise<SignalsSnapshot | null> {
  const id = campaignId(client, campaign);
  if (!id) return null;
  const cfg = client.signals;
  const key = quoteNumericId(id, "campaign id");
  const range = `segments.date BETWEEN '${isoDaysAgo(cfg.lookback_days)}' AND '${isoDaysAgo(0)}'`;

  const [spend, conv] = await Promise.all([
    ads.search<Row>(`SELECT search_term_view.search_term, ad_group.id, metrics.clicks, metrics.cost_micros
      FROM search_term_view WHERE campaign.id = ${key} AND ${range}`),
    ads.search<Row>(`SELECT search_term_view.search_term, ad_group.id, segments.conversion_action_name, metrics.all_conversions
      FROM search_term_view WHERE campaign.id = ${key} AND ${range} AND metrics.all_conversions > 0`),
  ]);

  const byTerm = new Map<string, TermSignal>();
  const get = (raw: string, adGroupId: string | null): TermSignal => {
    const k = normKey(raw);
    let row = byTerm.get(k);
    if (!row) {
      row = { term: k, adGroupId, clicks: 0, cost: 0, primary: 0, fallback: 0, offline: 0 };
      byTerm.set(k, row);
    }
    return row;
  };
  for (const r of spend) {
    const t = r.searchTermView?.searchTerm;
    if (!t) continue;
    const row = get(t, r.adGroup?.id ?? null);
    row.clicks += Number(r.metrics?.clicks ?? 0);
    row.cost += Number(r.metrics?.costMicros ?? 0) / 1e6;
  }
  const primaryNames = new Set(goalActions(client, campaign).map((a) => a.toLowerCase()));
  const offlineNames = new Set(primaryActions(client).map((a) => a.toLowerCase()));
  const fallbackName = cfg.fallback_action.toLowerCase();
  for (const r of conv) {
    const t = r.searchTermView?.searchTerm;
    if (!t) continue;
    const row = get(t, r.adGroup?.id ?? null);
    const action = (r.segments?.conversionActionName ?? "").toLowerCase();
    const n = Number(r.metrics?.allConversions ?? 0);
    if (primaryNames.has(action)) row.primary += n;
    else if (action === fallbackName) row.fallback += n;
    else if (offlineNames.has(action)) row.offline += n;
  }

  const terms = [...byTerm.values()];
  const totals = terms.reduce(
    (acc, t) => ({
      clicks: acc.clicks + t.clicks,
      cost: acc.cost + t.cost,
      primary: acc.primary + t.primary,
      fallback: acc.fallback + t.fallback,
      offline: acc.offline + t.offline,
    }),
    { clicks: 0, cost: 0, primary: 0, fallback: 0, offline: 0 },
  );
  return {
    lookbackDays: cfg.lookback_days,
    primaryAction: goalActions(client, campaign).join(" + "),
    fallbackAction: cfg.fallback_action,
    totals,
    primaryThin: totals.primary < cfg.fallback_when_primary_below,
    avgCostPerFallback: totals.fallback > 0 ? totals.cost / totals.fallback : null,
    avgFallbackRate: totals.clicks > 0 ? totals.fallback / totals.clicks : null,
    terms: terms.sort((a, b) => b.primary - a.primary || b.fallback - a.fallback || b.offline - a.offline || b.cost - a.cost),
  };
}

/**
 * PLG fallback promotion test. Only applies while Testers is thin on the
 * primary action. A term qualifies when it has enough fallback conversions AND
 * beats the Testers average on both cost per fallback conversion and fallback
 * rate by `fallback_better_than_avg` (1.25 = 25% better). "Above average" is
 * measured inside Testers, so it self-calibrates as the campaign grows.
 */
export function fallbackQualifies(
  client: ClientConfig,
  snap: SignalsSnapshot,
  term: string,
): { ok: boolean; reason: string; signal?: TermSignal } {
  const cfg = client.signals;
  if (!cfg.fallback_enabled) return { ok: false, reason: "fallback disabled" };
  if (!fallbackActive(client)) {
    return { ok: false, reason: `${cfg.fallback_action} is already a Testers goal action — judged on the primary bar` };
  }
  if (!snap.primaryThin) {
    return {
      ok: false,
      reason: `Testers has ${snap.totals.primary.toFixed(1)} ${snap.primaryAction} conversions (≥ ${cfg.fallback_when_primary_below}) — judge on the primary action`,
    };
  }
  const signal = snap.terms.find((t) => t.term === normKey(term));
  if (!signal) return { ok: false, reason: "term not found in Testers search terms" };
  if (signal.fallback < cfg.fallback_min_conversions) {
    return { ok: false, signal, reason: `${signal.fallback} ${cfg.fallback_action} < ${cfg.fallback_min_conversions}` };
  }
  const m = cfg.fallback_better_than_avg;
  const cpa = signal.cost / signal.fallback;
  const rate = signal.clicks > 0 ? signal.fallback / signal.clicks : 0;
  if (snap.avgCostPerFallback != null && cpa > snap.avgCostPerFallback / m) {
    return { ok: false, signal, reason: `cost per ${cfg.fallback_action} $${cpa.toFixed(0)} is not ${m}× better than the Testers average $${snap.avgCostPerFallback.toFixed(0)}` };
  }
  if (snap.avgFallbackRate != null && rate < snap.avgFallbackRate * m) {
    return { ok: false, signal, reason: `${cfg.fallback_action} rate ${(rate * 100).toFixed(1)}% is not ${m}× the Testers average ${(snap.avgFallbackRate * 100).toFixed(1)}%` };
  }
  return {
    ok: true,
    signal,
    reason: `${signal.fallback} ${cfg.fallback_action} at $${cpa.toFixed(0)} each (${(rate * 100).toFixed(1)}% of clicks) vs Testers average $${snap.avgCostPerFallback?.toFixed(0) ?? "—"} / ${((snap.avgFallbackRate ?? 0) * 100).toFixed(1)}%`,
  };
}

// --- landing pages ---------------------------------------------------------

/** host (sans www) + path, lowercased, no trailing slash — e.g. "example.com/ads/ecommerce". */
function pageKey(url: string): string | null {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.hostname.replace(/^www\./, "")}${path}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Allowed = not banned, and on the allowlist (proven /ads/ + nav/home pages).
 * An empty allowlist keeps the kit's original behaviour (any URL).
 */
export function landingPageAllowed(client: ClientConfig, url: string): boolean {
  const key = pageKey(url);
  if (!key) return false;
  const path = key.slice(key.indexOf("/"));
  const lp = client.landing_pages;
  if (lp.banned_paths.some((b) => path === b.toLowerCase() || path.startsWith(`${b.toLowerCase()}/`))) return false;
  if (lp.allowed.length === 0) return true;
  return lp.allowed.some((a) => pageKey(a.url) === key);
}

/** True when a page is reserved for price-intent terms and this term/group is not price-intent. */
export function priceOnlyBlocked(client: ClientConfig, url: string, text: string): boolean {
  const key = pageKey(url);
  if (!key) return false;
  const path = key.slice(key.indexOf("/"));
  const lp = client.landing_pages;
  const reserved = lp.price_only_paths.some((p) => path === p.toLowerCase());
  return reserved && !new RegExp(lp.price_intent, "i").test(text);
}

/** The segment page for a term / ad group name, if a segment matches and its page is allowed. */
export function segmentPage(client: ClientConfig, text: string): { url: string; segment: string } | null {
  for (const seg of client.landing_pages.segments) {
    if (!new RegExp(seg.match, "i").test(text)) continue;
    const url = seg.pages.find((u) => landingPageAllowed(client, u) && !priceOnlyBlocked(client, u, text));
    if (url) return { url, segment: seg.name };
  }
  return null;
}

/**
 * Where a promoted term's Winners ad should land. Preference:
 *  1. the page of the Testers ad group the term converted through — it is both
 *     intent-matched (the ad group is themed) and the page that just earned the
 *     conversion — if it is on the allowlist;
 *  2. the configured page for that ad group's theme (landing_pages.by_ad_group);
 *  3. promotion.landing_page_url.
 */
export async function resolvePromotionLandingPage(
  ads: Pick<AdsClient, "search">,
  client: ClientConfig,
  adGroupId: string | null,
  term = "",
): Promise<{
  url: string;
  source: "segment" | "best_variant" | "testers_ad_group" | "theme_map" | "default";
  segment?: string;
  copy?: { headlines: string[]; descriptions: string[]; adId: string };
} | null> {
  const usable = (url: string | null | undefined, text: string): url is string =>
    Boolean(url) && landingPageAllowed(client, url as string) && !priceOnlyBlocked(client, url as string, text);

  let groupName = "";
  let best: ReturnType<typeof bestVariant> = null;
  if (adGroupId) {
    const groups = await getAdTests(ads, client, "testing").catch(() => []);
    const group = groups.find((g) => g.adGroupId === adGroupId);
    groupName = group?.adGroupName ?? "";
    best = group ? bestVariant(group) : null;
  }
  const text = `${term} ${groupName}`.trim();
  const copyOf = (v: typeof best) =>
    v && v.headlines.length >= 3 && v.descriptions.length >= 2
      ? { headlines: v.headlines, descriptions: v.descriptions, adId: v.adId }
      : undefined;

  // 1. A variant that actually produced (conversions or PLG) wins on evidence.
  if (best && (best.conversions > 0 || best.fallback > 0) && usable(best.finalUrl, text)) {
    return { url: best.finalUrl as string, source: "best_variant", copy: copyOf(best) };
  }
  // 2. The segment's own page (SaaS, ecommerce sub-segments, firms…).
  const seg = segmentPage(client, text);
  if (seg) return { url: seg.url, source: "segment", segment: seg.segment, copy: copyOf(best) };
  // 3. The best variant by clicks, then any allowed page in the source ad group.
  if (best && best.clicks > 0 && usable(best.finalUrl, text)) {
    return { url: best.finalUrl as string, source: "best_variant", copy: copyOf(best) };
  }
  if (adGroupId) {
    const gid = quoteNumericId(adGroupId, "ad group id");
    const rows = await ads
      .search<{ adGroup?: { name?: string }; adGroupAd?: { ad?: { finalUrls?: string[] } } }>(
        `SELECT ad_group.name, ad_group_ad.ad.final_urls FROM ad_group_ad
         WHERE ad_group.id = ${gid} AND ad_group_ad.status = 'ENABLED'`,
      )
      .catch(() => []);
    for (const r of rows) {
      const url = r.adGroupAd?.ad?.finalUrls?.[0];
      if (usable(url, text)) return { url: url as string, source: "testers_ad_group" };
    }
    const name = rows[0]?.adGroup?.name || groupName;
    const mapped = name ? client.landing_pages.by_ad_group[name] : undefined;
    if (usable(mapped, text)) return { url: mapped as string, source: "theme_map" };
  }
  const fallback = client.promotion.landing_page_url;
  return usable(fallback, text) ? { url: fallback, source: "default" } : null;
}
