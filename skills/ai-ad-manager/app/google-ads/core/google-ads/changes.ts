import { getDb } from "../db/index";
import { createAdsClient, type AdsClient } from "./client";
import { loadClientConfig } from "./config";
import { liveBudgets, rebalanceBudgets } from "./writes";
import { campaignId, primaryActions, testingActions, writesEnabled, type ClientConfig } from "./types";
import { quoteNumericId, schemaFromClient, warehouseQuery } from "./warehouse";

// The agent makes every Testers/Winners move on its own EXCEPT budget
// increases, which wait for human approval. Every applied change is listed in
// the daily Testers digest with an Undo link that opens
// the ad manager's Changes tab (public/index.html, #gagent?tab=changes).
//
//   listChanges      Changes tab: applied / pending / undone writes
//   undoChange       reverse one applied write
//   approveChange    apply a pending budget increase
//   rejectChange     drop a pending budget increase
//   digestData       everything the Slack post needs (bin/gagent-report.js)

type ActionRow = {
  id: string;
  run_id: string;
  tool: string;
  input: unknown;
  result: unknown;
  dry_run: boolean;
  reason: string | null;
  created_at: Date;
  review_status: string | null;
  resolved_at: Date | null;
  undone_at: Date | null;
  undo_result: unknown;
};

type Result = {
  ok?: boolean;
  applied?: boolean;
  blocked?: string;
  error?: string;
  resourceNames?: string[];
  detail?: Record<string, unknown>;
  pendingApproval?: boolean;
};

const UNDOABLE = new Set([
  "add_negative",
  "remove_negative",
  "pause_ad",
  "pause_ad_group",
  "promote_search_term",
  "rebalance_budgets",
]);

function rec(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
function res(row: ActionRow): Result {
  return rec(row.result) as Result;
}
function money(n: unknown): string {
  return `$${Number(n ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function campaignLabel(client: ClientConfig, role: unknown): string {
  return role === "winners" ? client.campaigns.winners_campaign_name : client.campaigns.testing_campaign_name;
}

export type ChangeState = "applied" | "pending" | "approved" | "rejected" | "undone" | "preview";

export function changeState(row: ActionRow): ChangeState | null {
  const r = res(row);
  if (row.undone_at) return "undone";
  if (row.review_status === "pending") return "pending";
  if (row.review_status === "rejected") return "rejected";
  if (row.review_status === "approved") return "approved";
  if (r.applied) return "applied";
  if (row.dry_run && r.ok && !r.blocked && !r.error) return "preview";
  return null; // blocked / refused / no-op attempts are not changes
}

/** One plain-English line per change (shared by the Changes tab and Slack). */
export function describeChange(client: ClientConfig, row: ActionRow): string {
  const i = rec(row.input);
  const d = rec(res(row).detail);
  switch (row.tool) {
    case "add_negative":
      return `Added negative \`${i.term}\` (${String(i.matchType ?? "").toLowerCase()}) to ${campaignLabel(client, i.campaign)}`;
    case "remove_negative":
      return `Removed negative \`${d.term ?? i.resourceName}\` from ${campaignLabel(client, i.campaign)}`;
    case "pause_ad":
      return `Paused ad ${i.adId}${d.headline1 ? ` ("${d.headline1}")` : ""}${d.finalUrl ? ` → ${String(d.finalUrl).replace(/^https?:\/\//, "")}` : ""} in ${campaignLabel(client, i.campaign)}`;
    case "pause_ad_group":
      return `Paused ad group ${d.adGroupName ? `"${d.adGroupName}"` : i.adGroupId} in ${campaignLabel(client, i.campaign)}`;
    case "promote_search_term":
      return `Promoted \`${i.term}\` to ${client.campaigns.winners_campaign_name} (exact match${d.landingPage ? `, lands on ${String(d.landingPage).replace(/^https?:\/\//, "")}` : ""})`;
    case "rebalance_budgets": {
      const p = rec(d.previous);
      const n = rec(d.proposed ?? i);
      return `Budgets: Testers ${money(p.testingDaily)} → ${money(n.testingDaily)}, Winners ${money(p.winnersDaily)} → ${money(n.winnersDaily)} per day`;
    }
    default:
      return `${row.tool}`;
  }
}

async function actionsSince(clientKey: string, days: number): Promise<ActionRow[]> {
  return (await getDb()
    .selectFrom("google_ads_actions")
    .selectAll()
    .where("client_key", "=", clientKey)
    .where("created_at", ">=", new Date(Date.now() - days * 86_400_000))
    .orderBy("created_at", "desc")
    .execute()) as unknown as ActionRow[];
}

async function getAction(id: string, clientKey: string): Promise<ActionRow | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  return (await getDb()
    .selectFrom("google_ads_actions")
    .selectAll()
    .where("id", "=", id)
    .where("client_key", "=", clientKey)
    .executeTakeFirst()) as unknown as ActionRow | undefined;
}

function view(client: ClientConfig, row: ActionRow) {
  const state = changeState(row);
  return {
    id: row.id,
    runId: row.run_id,
    tool: row.tool,
    createdAt: row.created_at,
    state,
    summary: describeChange(client, row),
    reason: row.reason,
    canUndo: state === "applied" || state === "approved" ? UNDOABLE.has(row.tool) : false,
    canApprove: state === "pending",
    resolvedAt: row.resolved_at,
    undoneAt: row.undone_at,
    undoResult: row.undo_result,
    detail: res(row).detail ?? null,
    input: row.input,
  };
}

export async function listChanges(days = 30) {
  const client = loadClientConfig();
  const rows = await actionsSince(client.client_key, days);
  const changes = rows.filter((r) => changeState(r) !== null).map((r) => view(client, r));
  return {
    writesEnabled: writesEnabled(client),
    days,
    changes,
    blockedCount: rows.length - changes.length,
  };
}

async function adsOrThrow(client: ClientConfig): Promise<AdsClient> {
  const ads = await createAdsClient(client, 50);
  if (!ads) throw new Error("Google Ads credentials missing");
  return ads;
}

function cid(client: ClientConfig): string {
  return client.google_ads.customer_id.replace(/-/g, "");
}

/** The mutate operations that reverse one applied write. */
function undoOperations(client: ClientConfig, row: ActionRow): unknown[] {
  const i = rec(row.input);
  const r = res(row);
  const d = rec(r.detail);
  const names = r.resourceNames ?? [];
  const customer = cid(client);
  switch (row.tool) {
    case "add_negative": {
      const name = names[0];
      if (!name) throw new Error("no resource name recorded for this negative");
      return [
        name.includes("/campaignCriteria/")
          ? { campaignCriterionOperation: { remove: name } }
          : { adGroupCriterionOperation: { remove: name } },
      ];
    }
    case "remove_negative": {
      if (!d.term || !d.matchType) throw new Error("this removal predates undo support (term not recorded)");
      const keyword = { text: d.term, matchType: d.matchType };
      return [
        d.scope === "campaign"
          ? { campaignCriterionOperation: { create: { campaign: `customers/${customer}/campaigns/${d.campaignId}`, negative: true, keyword } } }
          : { adGroupCriterionOperation: { create: { adGroup: `customers/${customer}/adGroups/${d.adGroupId}`, negative: true, keyword } } },
      ];
    }
    case "pause_ad":
      return [
        {
          adGroupAdOperation: {
            update: { resourceName: `customers/${customer}/adGroupAds/${i.adGroupId}~${i.adId}`, status: "ENABLED" },
            updateMask: "status",
          },
        },
      ];
    case "pause_ad_group":
      return [
        {
          adGroupOperation: {
            update: { resourceName: `customers/${customer}/adGroups/${i.adGroupId}`, status: "ENABLED" },
            updateMask: "status",
          },
        },
      ];
    case "promote_search_term": {
      // Reverse = lift the Testers exact negative and pause the new Winners
      // ad group (paused, not removed, so its history stays inspectable).
      const ops: unknown[] = [];
      const neg = names.find((n) => n.includes("/campaignCriteria/"));
      const group = names.find((n) => /\/adGroups\/\d+$/.test(n));
      if (neg) ops.push({ campaignCriterionOperation: { remove: neg } });
      if (group) ops.push({ adGroupOperation: { update: { resourceName: group, status: "PAUSED" }, updateMask: "status" } });
      if (!ops.length) throw new Error("no resource names recorded for this promotion");
      return ops;
    }
    case "rebalance_budgets": {
      const p = rec(d.previous);
      const b = rec(d.budgetResources);
      if (!b.testing || !b.winners || p.testingDaily == null) throw new Error("this budget change predates undo support");
      return [
        { campaignBudgetOperation: { update: { resourceName: b.testing, amountMicros: Math.round(Number(p.testingDaily) * 1_000_000) }, updateMask: "amount_micros" } },
        { campaignBudgetOperation: { update: { resourceName: b.winners, amountMicros: Math.round(Number(p.winnersDaily) * 1_000_000) }, updateMask: "amount_micros" } },
      ];
    }
    default:
      throw new Error(`${row.tool} cannot be undone`);
  }
}

export async function undoChange(id: string) {
  const client = loadClientConfig();
  const row = await getAction(id, client.client_key);
  if (!row) return { ok: false, status: 404, error: "change not found" };
  const state = changeState(row);
  if (state === "undone") return { ok: true, already: true, summary: describeChange(client, row) };
  if (state !== "applied" && state !== "approved") {
    return { ok: false, status: 409, error: `this change is ${state ?? "not applied"}, nothing to undo` };
  }
  const ops = undoOperations(client, row);
  const ads = await adsOrThrow(client);
  // An undo is a write like any other: with writes.enabled off it is only
  // validated (validateOnly) and the change stays applied.
  if (!writesEnabled(client)) {
    await ads.mutate(ops, true);
    return {
      ok: false,
      status: 409,
      validated: true,
      error: "writes.enabled is false in the Google Ads client config — the undo was validated only, nothing changed in Google Ads.",
    };
  }
  const out = await ads.mutate(ops, false);
  await getDb()
    .updateTable("google_ads_actions")
    .set({ undone_at: new Date(), undo_result: { resourceNames: out.resourceNames, by: "dashboard" } })
    .where("id", "=", row.id)
    .execute();
  return { ok: true, summary: describeChange(client, row) };
}

export async function approveChange(id: string) {
  const client = loadClientConfig();
  const row = await getAction(id, client.client_key);
  if (!row) return { ok: false, status: 404, error: "change not found" };
  if (row.review_status !== "pending") return { ok: false, status: 409, error: `this change is ${changeState(row)}, not pending` };
  if (row.tool !== "rebalance_budgets") return { ok: false, status: 400, error: `${row.tool} has no approval path` };
  const d = rec(res(row).detail);
  const prev = rec(d.previous);
  const next = rec(d.proposed);
  const ads = await adsOrThrow(client);
  // Refuse a stale proposal: if someone moved the budgets since the agent
  // proposed this, the "from" numbers a human approved are no longer true.
  const testing = campaignId(client, "testing");
  const winners = campaignId(client, "winners");
  const live = await liveBudgets(ads, [testing!, winners!]);
  const now = (cid2: string | null) => Math.round((live.find((l) => l.campaignId === cid2)?.daily ?? 0) * 100) / 100;
  if (Math.abs(now(testing) - Number(prev.testingDaily)) > 0.01 || Math.abs(now(winners) - Number(prev.winnersDaily)) > 0.01) {
    return {
      ok: false,
      status: 409,
      error: `budgets changed since this was proposed (now Testers ${money(now(testing))}, Winners ${money(now(winners))}). Reject it; the agent will re-propose if it still makes sense.`,
    };
  }
  const result = await rebalanceBudgets(ads, client, {
    testingDaily: Number(next.testingDaily),
    winnersDaily: Number(next.winnersDaily),
    dryRun: !writesEnabled(client),
    approved: true,
  });
  if (!result.ok || !result.applied) return { ok: false, status: 502, error: result.error ?? result.blocked ?? "not applied", result };
  await getDb()
    .updateTable("google_ads_actions")
    .set({ review_status: "approved", resolved_at: new Date(), result })
    .where("id", "=", row.id)
    .execute();
  return { ok: true, summary: describeChange(client, { ...row, result }) };
}

export async function rejectChange(id: string) {
  const client = loadClientConfig();
  const row = await getAction(id, client.client_key);
  if (!row) return { ok: false, status: 404, error: "change not found" };
  if (row.review_status !== "pending") return { ok: false, status: 409, error: `this change is ${changeState(row)}, not pending` };
  await getDb()
    .updateTable("google_ads_actions")
    .set({ review_status: "rejected", resolved_at: new Date() })
    .where("id", "=", row.id)
    .execute();
  return { ok: true, summary: describeChange(client, row) };
}

// ---------------------------------------------------------------------------
// Daily Testers digest (bin/gagent-report.js renders it for a chat channel)

type StatRow = { cid: string; d: string; impr: number; clk: number; spend: number; conv: number };

async function campaignDaily(client: ClientConfig, ids: string[], fromDate: string): Promise<StatRow[]> {
  const schema = schemaFromClient(client);
  if (!schema || !ids.length) return [];
  const list = ids.map((id) => `'${quoteNumericId(id)}'`).join(", ");
  const out = await warehouseQuery(`SELECT toString(id) AS cid, toString(toDate(date)) AS d,
      sum(impressions) AS impr, sum(clicks) AS clk, sum(cost_micros) / 1e6 AS spend, sum(conversions) AS conv
    FROM ${schema}.campaign_stats
    WHERE toString(id) IN (${list}) AND toDate(date) >= toDate('${fromDate.replace(/[^0-9-]/g, "")}')
    GROUP BY cid, d`);
  return (out.results as Record<string, unknown>[]).map((r) => ({
    cid: String(r.cid),
    d: String(r.d),
    impr: Number(r.impr) || 0,
    clk: Number(r.clk) || 0,
    spend: Number(r.spend) || 0,
    conv: Number(r.conv) || 0,
  }));
}

function sumRows(rows: StatRow[]) {
  const t = rows.reduce(
    (a, r) => ({ impr: a.impr + r.impr, clk: a.clk + r.clk, spend: a.spend + r.spend, conv: a.conv + r.conv }),
    { impr: 0, clk: 0, spend: 0, conv: 0 },
  );
  return { ...t, cpc: t.clk ? t.spend / t.clk : null, cpa: t.conv ? t.spend / t.conv : null };
}

function isoDay(offset: number, from: string): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

export async function digestData() {
  const client = loadClientConfig();
  const db = getDb();
  const latest = await db
    .selectFrom("google_ads_runs")
    .select(["id", "started_at", "finished_at", "status", "dry_run", "report"])
    .where("client_key", "=", client.client_key)
    .orderBy("started_at", "desc")
    .executeTakeFirst();

  // Every run in the 20h before the latest one (the daily run plus any manual
  // re-run that day), so a second run never hides the first run's changes.
  const runActions = latest
    ? ((await db
        .selectFrom("google_ads_actions")
        .selectAll()
        .where("client_key", "=", client.client_key)
        .where("created_at", ">=", new Date(new Date(latest.started_at).getTime() - 20 * 3_600_000))
        .orderBy("created_at", "asc")
        .execute()) as unknown as ActionRow[])
    : [];
  const changes = runActions.filter((r) => changeState(r) !== null).map((r) => view(client, r));
  const pendingRows = (await db
    .selectFrom("google_ads_actions")
    .selectAll()
    .where("client_key", "=", client.client_key)
    .where("review_status", "=", "pending")
    .orderBy("created_at", "asc")
    .execute()) as unknown as ActionRow[];
  const pending = pendingRows.filter((r) => !runActions.some((a) => a.id === r.id)).map((r) => view(client, r));
  const blocked = runActions
    .filter((r) => changeState(r) === null)
    .map((r) => ({ tool: r.tool, input: r.input, blocked: res(r).blocked ?? null, error: res(r).error ?? null }));

  // Metrics: Testers + Winners, and the neighbour campaigns Testers might
  // starve (digest.watch_campaigns) — yesterday vs the 7 days before it.
  const dg = client.digest;
  const testing = campaignId(client, "testing");
  const winners = campaignId(client, "winners");
  const watch = dg?.watch_campaigns ?? [];
  const asOfRow = await warehouseQuery(`SELECT toString(max(toDate(date))) AS d FROM ${schemaFromClient(client)}.campaign_stats`);
  // Last COMPLETE day: the warehouse carries a partial row for today, which
  // made "yesterday" look like a traffic collapse on the first test render.
  const todayET = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const maxD = String((asOfRow.results[0] as Record<string, unknown>)?.d ?? "");
  const asOf = [maxD || isoDay(-1, todayET), isoDay(-1, todayET)].sort()[0];
  const since = dg?.since ?? isoDay(-30, asOf);
  const from = [isoDay(-7, asOf), since].sort()[0];
  const rows = await campaignDaily(client, [testing, winners, ...watch.map((w) => w.id)].filter(Boolean) as string[], from);
  const block = (id: string | null) => {
    const mine = rows.filter((r) => r.cid === id);
    return {
      yesterday: sumRows(mine.filter((r) => r.d === asOf)),
      prior7: sumRows(mine.filter((r) => r.d < asOf && r.d >= isoDay(-7, asOf))),
      sinceStart: sumRows(mine.filter((r) => r.d >= since)),
    };
  };

  return {
    client: {
      testingName: client.campaigns.testing_campaign_name,
      winnersName: client.campaigns.winners_campaign_name,
      targetCpa: client.thresholds.target_cpa,
      testingActions: testingActions(client),
      winnersActions: primaryActions(client),
    },
    writesEnabled: writesEnabled(client),
    paused: client.agent.paused ?? null,
    run: latest
      ? { id: latest.id, startedAt: latest.started_at, finishedAt: latest.finished_at, status: latest.status, dryRun: latest.dry_run, report: latest.report }
      : null,
    changes,
    pending,
    blocked,
    metrics: {
      asOf,
      since,
      checkpointSpend: dg?.checkpoint_spend ?? null,
      testing: block(testing),
      winners: block(winners),
      watch: watch.map((w) => ({ name: w.name, ...block(w.id) })),
    },
  };
}
