import { parseArgs } from "node:util";
import { sql } from "kysely";
import { Graphed } from "@graphed-inc/sdk";
import { destroyDb, getDb } from "@app/core";
import { approveJob, planEnrichment, runJob, settleBilling } from "@app/core/tam/enrichment";
import { DEFAULT_CRM_EXCLUDE } from "@app/core/tam/crm-lifecycle";

// SaaS revenue via Apollo organization enrich (apollo:organizations.enrich, $0.0092/match, a no-match is not billed).
// SaaS accounts often have a revenue band but no dollar figure; tier 1 = the ones with a live signal.
//
//   npm run saas-revenue -- --dry-run                      selection + cost + budget headroom, writes NOTHING
//   npm run saas-revenue -- --status                       what was selected / spent / found so far
//   npm run saas-revenue -- --probe 25 --cap 0.25 --approval "<approver's words>" --by "<name>"
//   npm run saas-revenue -- --tier signals --cap 24 --approval "<approver's words>" --by "<name>" [--chunk 250] [--concurrency 4]
//
// Resumable and loop-safe: accounts that already have an Apollo org lookup in the last 180 days (any adapter: apollo_org,
// factors_apollo_org, funding_apollo_org) are not selected again, so a chunk can never re-plan the same accounts; a chunk
// that makes no fresh calls (or a repeated account) stops the run. The approval text is whatever the caller passes, recorded
// verbatim with a hard cap; nothing is hard-coded. Paid enrichment must already be enabled (admin paid enable).
//
// "Live signal": accounts.hit_any_signal is true
// (TAM-sheet intent: website visit in 12 months and/or new leader in 3 months, kept current by the Factors feed)
// and the signal has not expired (signal_expires.hit_any_signal). Then the default CRM stage exclusions apply
// (customer, pipeline, prospect, churned, disqualified, competitor).
const { values } = parseArgs({
  options: {
    probe: { type: "string" }, tier: { type: "string" }, cap: { type: "string" }, approval: { type: "string" }, "dry-run": { type: "boolean", default: false },
    status: { type: "boolean", default: false }, chunk: { type: "string", default: "250" }, concurrency: { type: "string", default: "4" }, by: { type: "string", default: "admin" },
  },
});

const UNIT_USD = 0.0092;
const BY_PREFIX = "saas-revenue-apollo";
const APOLLO_ADAPTERS = ["apollo_org", "factors_apollo_org", "funding_apollo_org"];
const db = getDb();
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

/** Tier 1 candidates, best first: new leader, then most recent site visit, then biggest revenue band. */
const candidatesSql = (limit: number, opts: { probe?: boolean; excludeIds?: string[] } = {}) => sql<{ id: string }>`
  select a.id from accounts a
  left join lateral (select max(web_last_visit) as v from factors_domains where account_id = a.id) f on true
  where a.tam_status = 'active' and a.tam_segment = 'saas' and a.revenue_annual_usd is null and not a.hosted_store
    and a.hit_any_signal is true
    and (a.signal_expires->>'hit_any_signal' is null or (a.signal_expires->>'hit_any_signal')::timestamptz > now())
    and (a.crm_lifecycle is null or a.crm_lifecycle <> all(${[...DEFAULT_CRM_EXCLUDE]}::text[]))
    and not exists (select 1 from provider_runs r where r.account_id = a.id and r.adapter = any(${APOLLO_ADAPTERS}::text[]) and r.created_at > now() - interval '180 days'
      and (r.status in ('parsed', 'ready', 'reserved', 'started') or (r.status = 'failed' and r.attempts >= 2)))
    ${opts.excludeIds?.length ? sql`and a.id <> all(${opts.excludeIds}::bigint[])` : sql``}
  order by ${opts.probe ? sql`md5(a.id::text)` : sql`(a.sig_new_leader is true) desc, f.v desc nulls last,
    (case when a.revenue_range ~* '^\\$?[0-9.]+\\s*[kmb]' then substring(a.revenue_range from '^\\$?([0-9.]+)')::numeric
      * case lower(substring(a.revenue_range from '^\\$?[0-9.]+\\s*([kmbKMB])')) when 'k' then 1e3 when 'm' then 1e6 else 1e9 end end) desc nulls last, a.id`}
  limit ${limit}`;

async function headroom() {
  const lim = Object.fromEntries((await db.selectFrom("spend_limits").select(["scope", "cap_usd"]).execute()).map((r) => [r.scope, Number(r.cap_usd)]));
  const q = (since: string) => sql<{ c: string }>`select coalesce(sum(case when billing_settled then coalesce(billed_usd, 0) else max_usd end), 0) as c from provider_runs where created_at >= ${sql.raw(since)}`.execute(db).then((r) => Number(r.rows[0].c));
  const month = await q("date_trunc('month', now())");
  const day = await q("date_trunc('day', now())");
  const enabled = (await db.selectFrom("app_settings").select("value").where("key", "=", "paid_enrichment_enabled").executeTakeFirst())?.value;
  return { paidEnrichmentEnabled: enabled, dailyLimit: lim.daily, dailySpentToday: day, monthlyLimit: lim.monthly, monthSpent: month, monthlyHeadroom: lim.monthly - month, dailyHeadroom: lim.daily - day };
}

async function committed(by: string): Promise<number> {
  const r = await sql<{ c: string }>`select coalesce(sum(case when r.billing_settled then coalesce(r.billed_usd, 0) else r.max_usd end), 0) as c
    from provider_runs r join enrichment_jobs j on j.id = r.first_job_id where j.created_by like ${by + "%"}`.execute(db);
  return Number(r.rows[0].c);
}

async function selectionCounts() {
  const total = await sql<Record<string, number>>`select
    count(*) filter (where tam_segment = 'saas' and tam_status = 'active' and revenue_annual_usd is null)::int as saas_no_dollar,
    count(*) filter (where tam_segment = 'saas' and tam_status = 'active' and revenue_annual_usd is null and hit_any_signal)::int as with_live_signal,
    count(*) filter (where tam_segment = 'saas' and tam_status = 'active' and revenue_annual_usd is null and hit_any_signal and crm_lifecycle = any(${[...DEFAULT_CRM_EXCLUDE]}::text[]))::int as hidden_stage
    from accounts`.execute(db);
  const sel = await sql<{ n: number }>`select count(*)::int as n from (${candidatesSql(1_000_000)}) x`.execute(db);
  return { ...total.rows[0], tier1_selectable_now: sel.rows[0].n };
}

async function status(): Promise<void> {
  const sel = await selectionCounts();
  const r = await sql<Record<string, unknown>>`select j.created_by, count(distinct j.id)::int as jobs, count(*)::int as runs,
      count(*) filter (where r.status = 'parsed')::int as parsed, count(*) filter (where r.status = 'failed')::int as failed,
      count(*) filter (where coalesce(r.billed_usd, 0) = 0 and r.billing_settled)::int as unbilled,
      count(*) filter (where r.parse_summary->'answered' ? 'revenue')::int as got_revenue,
      coalesce(sum(r.billed_usd), 0) as billed_usd
    from provider_runs r join enrichment_jobs j on j.id = r.first_job_id where j.created_by like ${BY_PREFIX + "%"} group by 1 order by 1`.execute(db);
  console.log(JSON.stringify({ selection: sel, byPhase: r.rows, headroom: await headroom() }, null, 2));
}

async function dryRun(): Promise<void> {
  const n = Number(values.probe ?? 0);
  const sel = await selectionCounts();
  const top = await sql`select a.domain, a.revenue_range, a.crm_lifecycle, a.sig_new_leader as new_leader from accounts a join (${candidatesSql(10)}) c on c.id = a.id`.execute(db);
  console.log(JSON.stringify({
    mode: "dry-run (nothing planned, approved or called)",
    selection: sel,
    wouldProbe: n || null,
    worstCaseUsd: { probe25: Math.round(25 * UNIT_USD * 10000) / 10000, tier1: Math.round(sel.tier1_selectable_now * UNIT_USD * 100) / 100 },
    adapter: { key: "apollo_org", toolId: "apollo:organizations.enrich", unitUsd: UNIT_USD, group: "revenue", note: "no-match is not billed; revenue only written for non-ecom when annual_revenue > 0" },
    firstTenInOrder: top.rows,
    headroom: await headroom(),
  }, null, 2));
}

async function run(phase: "probe" | "tier", total: number, cap: number, approval: string): Promise<void> {
  const by = `${BY_PREFIX}-${phase}`;
  const chunk = phase === "probe" ? total : Number(values.chunk);
  const concurrency = Number(values.concurrency);
  const graphed = new Graphed();
  const seen = new Set<string>();
  let done = 0;
  while (done < total) {
    const spent = await committed(BY_PREFIX);
    const remaining = Math.round((cap - spent) * 10000) / 10000;
    if (remaining < UNIT_USD) { log(`cap $${cap} reached (committed $${spent.toFixed(4)})`); break; }
    const want = Math.min(chunk, total - done, Math.floor(remaining / UNIT_USD));
    const ids = (await candidatesSql(want, { probe: phase === "probe", excludeIds: [...seen] }).execute(db)).rows.map((r) => r.id);
    if (!ids.length) { log("no accounts left to look up"); break; }
    if (ids.some((id) => seen.has(id))) { log("STOP: chunk repeats an account already attempted this run"); break; }
    ids.forEach((id) => seen.add(id));
    const plan = await planEnrichment(db, { accountIds: ids, groups: ["revenue"], createdBy: by, stage: "batch" });
    if (plan.fetchCalls === 0) { log("nothing to buy in this chunk — stopping"); break; }
    await approveJob(db, plan.jobId, { capUsd: Math.min(plan.maxUsd, remaining), by: values.by!, approvalText: `${approval} [saas-revenue ${phase}; total cap $${cap}; chunk of ${ids.length}]` });
    const report = await runJob(db, graphed.tools, plan.jobId, { concurrency, waitSeconds: 120 });
    done += ids.length;
    log(`${phase}: job ${plan.jobId} — ${report.items.freshCalls} lookups, ${report.accounts.enriched} with revenue, $${(report.usd.actualSettled + report.usd.pendingBillingWorstCase).toFixed(4)}; committed $${(await committed(BY_PREFIX)).toFixed(4)}`);
    if (report.stopReason) { log(`STOP — ${report.stopReason}`); break; }
    if (report.items.freshCalls === 0) { log("chunk made no fresh calls — stopping (loop guard)"); break; } // the instagram loop bug, not repeated
  }
  await settleBilling(db, graphed.tools);
  await status();
}

async function main(): Promise<void> {
  if (values.status) return status();
  if (values["dry-run"]) return dryRun();
  const approval = values.approval?.trim();
  if (!approval) throw new Error("--approval \"<the owner's words>\" is required (recorded verbatim; never hard-coded)");
  const cap = Number(values.cap);
  if (!(cap > 0)) throw new Error("--cap <usd> is required");
  if (values.probe) {
    const n = Number(values.probe);
    if (!(n >= 1 && n <= 100)) throw new Error("--probe must be 1-100");
    return run("probe", n, cap, approval);
  }
  if (values.tier !== "signals") throw new Error("pass --probe N or --tier signals (or --dry-run / --status)");
  return run("tier", 1_000_000, cap, approval);
}

main()
  .then(() => destroyDb())
  .catch(async (e) => {
    console.error(e);
    await destroyDb();
    process.exit(1);
  });
