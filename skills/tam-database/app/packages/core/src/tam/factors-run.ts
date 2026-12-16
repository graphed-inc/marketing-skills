import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { downloadText, storageConfigured, storageExists } from "../storage";
import { CLASSIFY_VERSION, HIGH_INTENT, REPORT_PREFIX, factorsSetting, ingestReportDay, linkAccounts, reclassifyStored, refreshCrm, refreshRollups, syncJourney, writeVisitSignals } from "./factors";
import { noiseReason, runGate, type GateReport } from "./factors-gate";
import { filterJourneyDomains } from "./factors-lists";
import { ingestPendingImpressions } from "./ad-impressions";

// The daily Factors job (Graphed cron, after the cloud routine has dropped yesterday's report
// into project storage at factors/report/<YYYY-MM-DD>.json):
//
//   1 ingest   report files not ingested yet → factors_report_rows / factors_domains
//   2 journey  paced journey syncs, in priority order: TAM accounts seen since their last sync,
//              gate candidates, then pending domains that passed the free gate checks
//   3 rollups  activity rollups, dated website-visit signals, HubSpot touch state
//   4 gate     ICP gate for domains not in the TAM
//
// Re-running is safe: days re-ingest in place, journey events dedupe on event id, Apollo
// lookups are reused within 180 days.

type DB = Kysely<Database>;

export interface RunReport {
  startedAt: string;
  finishedAt?: string;
  ingested: { day: string; rows: number; domains: number }[];
  linkedin?: { key: string; companies: number; impressions: number }[]; // LinkedIn ad impressions files (ad-impressions.ts)
  journey: { attempted: number; ok: number; none: number; error: number; throttled: boolean; skippedForCap: number };
  rollups: number;
  visitSignals: number;
  crm: number;
  gate?: GateReport;
  notes: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const JOURNEY_TIME_BUDGET_MS = 2 * 3600_000; // leaves an hour of the 3-hour job timeout for rollups and the gate

/**
 * Report files in storage for the last `days` ET days that aren't ingested yet (or all of them with
 * `reingest`). Graphed storage has no object listing, so each day's key is probed directly.
 */
export async function ingestPending(db: DB, opts: { reingest?: boolean; days?: number; log?: (m: string) => void } = {}) {
  if (!storageConfigured()) return [];
  const done = new Set((await db.selectFrom("factors_report_days").select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as("d")).execute()).map((r) => r.d));
  const out = [];
  for (let back = opts.days ?? 14; back >= 1; back--) {
    const day = new Date(Date.now() - back * 86400000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    if (done.has(day) && !opts.reingest) continue;
    const key = `${REPORT_PREFIX}${day}.json`;
    if (!(await storageExists(key))) continue;
    const r = await ingestReportDay(db, day, await downloadText(key), key);
    opts.log?.(`ingested ${day}: ${r.rows} rows, ${r.domains} domains`);
    out.push(r);
  }
  return out;
}

/**
 * Journey sync order (a large account backfill must not starve the gate):
 *   1 TAM accounts seen in the feed since their last sync (their rollups are what the team filters on)
 *   2 domains not in the TAM that pass the free gate checks (new prospects)
 *   3 backfill — TAM accounts never seen in the feed, highest revenue first
 */
async function journeyTargets(db: DB): Promise<string[]> {
  const tam = await sql<{ domain: string; backfill: boolean }>`
    select f.domain, f.last_seen is null as backfill from factors_domains f join accounts a on a.id = f.account_id
    where a.tam_status in ('active', 'candidate')
      and (f.journey_checked_at is null or f.last_seen >= (f.journey_checked_at at time zone 'America/New_York')::date)
    order by f.last_seen desc nulls last, a.revenue_annual_usd desc nulls last, f.domain`.execute(db);
  // Gate: pending domains that pass the free checks and haven't been looked up (a 'none' is retried after 3 days).
  const high = sql.join(HIGH_INTENT.map((c) => sql`${c}`));
  const gate = await sql<{ domain: string; web_rows: number; app_rows: number; hi_rows: number; days: number }>`
    select f.domain,
      count(*) filter (where r.surface = 'web')::int as web_rows,
      count(*) filter (where r.surface = 'app')::int as app_rows,
      count(*) filter (where r.page_class in (${high}))::int as hi_rows,
      count(distinct r.day)::int as days
    from factors_domains f
    left join accounts a on a.id = f.account_id
    join factors_report_rows r on r.domain = f.domain and r.day > current_date - 30
    where f.gate_status = 'pending' and (f.account_id is null or a.tam_status = 'rejected')
      and (f.journey_status is null or (f.journey_status in ('none','error') and f.journey_checked_at < now() - interval '3 days'))
    group by f.domain
    order by max(r.day) desc`.execute(db);
  const gateDomains = gate.rows
    .filter((r) => (r.web_rows >= 2 || r.app_rows > 0 || r.hi_rows > 0 || r.days >= 2) && !noiseReason(r.domain))
    .map((r) => r.domain);
  // Junk hosts (free-mail, ISP, throwaway hosting, malformed) never get a per-domain call; order is unchanged.
  return filterJourneyDomains([...new Set([
    ...tam.rows.filter((r) => !r.backfill).map((r) => r.domain),
    ...gateDomains,
    ...tam.rows.filter((r) => r.backfill).map((r) => r.domain),
  ])]).kept;
}

export async function runFactorsDaily(db: DB, graphed: Graphed, opts: { log?: (m: string) => void; maxJourney?: number; skipGate?: boolean } = {}): Promise<RunReport> {
  const log = opts.log ?? (() => {});
  const report: RunReport = { startedAt: new Date().toISOString(), ingested: [], journey: { attempted: 0, ok: 0, none: 0, error: 0, throttled: false, skippedForCap: 0 }, rollups: 0, visitSignals: 0, crm: 0, notes: [] };

  // 0 — page classes changed since events were stored: re-classify once
  if (Number(await factorsSetting(db, "factors_classify_version", 1)) < CLASSIFY_VERSION) {
    const r = await reclassifyStored(db);
    report.notes.push(`re-classified ${r.events} events and ${r.reportRows} report rows (classes v${CLASSIFY_VERSION})`);
    await db.insertInto("app_settings").values({ key: "factors_classify_version", value: JSON.stringify(CLASSIFY_VERSION) }).onConflict((oc) => oc.column("key").doUpdateSet({ value: JSON.stringify(CLASSIFY_VERSION), updated_at: new Date() })).execute();
  }

  // 1 — ingest
  if (storageConfigured()) {
    report.ingested = await ingestPending(db, { log });
    try {
      report.linkedin = (await ingestPendingImpressions(db, { log })).map((r) => ({ key: r.key, companies: r.seen, impressions: r.impressions }));
    } catch (e) {
      report.notes.push(`LinkedIn impressions ingest failed: ${(e as Error).message.slice(0, 200)}`);
    }
  } else report.notes.push("project storage not configured here — no report files ingested");
  await linkAccounts(db);

  // 2 — journeys, paced and capped per day
  const cap = opts.maxJourney ?? Number(await factorsSetting(db, "factors_journey_daily_cap", 600));
  const pacing = Number(await factorsSetting(db, "factors_journey_pacing_ms", 18000));
  const today = new Date().toISOString().slice(0, 10);
  const counter = await factorsSetting<{ day: string; n: number }>(db, "factors_journey_calls", { day: today, n: 0 });
  let used = counter.day === today ? counter.n : 0;
  const targets = await journeyTargets(db);
  const synced: string[] = [];
  log(`journey: ${targets.length} domains to sync, ${Math.max(cap - used, 0)} calls left today, ${pacing / 1000}s apart`);
  const t0 = Date.now();
  for (const domain of targets) {
    if (used >= cap || Date.now() - t0 > JOURNEY_TIME_BUDGET_MS) { report.journey.skippedForCap = targets.length - report.journey.attempted; break; }
    if (report.journey.attempted > 0) await sleep(pacing);
    const { status, detail } = await syncJourney(db, domain);
    if (status === "error" && report.journey.error < 3) report.notes.push(`journey ${domain}: ${detail}`);
    used++;
    report.journey.attempted++;
    if (status === "throttled") { report.journey.throttled = true; report.notes.push("Factors API throttled (429) — stopped; the rest sync next run"); break; }
    report.journey[status]++;
    if (status === "ok") synced.push(domain);
    if (report.journey.attempted % 25 === 0) log(`  journey ${report.journey.attempted}/${targets.length}`);
  }
  await db.insertInto("app_settings").values({ key: "factors_journey_calls", value: JSON.stringify({ day: today, n: used }) }).onConflict((oc) => oc.column("key").doUpdateSet({ value: JSON.stringify({ day: today, n: used }), updated_at: new Date() })).execute();

  // 3 — rollups. Every domain with events is refreshed so 7/30/90-day windows roll forward daily.
  const withEvents = (await db.selectFrom("factors_domains").select("domain").where("journey_status", "=", "ok").execute()).map((r) => r.domain);
  for (let i = 0; i < withEvents.length; i += 2000) report.rollups += await refreshRollups(db, withEvents.slice(i, i + 2000));
  report.visitSignals = await writeVisitSignals(db, synced);
  const crmTargets = await sql<{ domain: string }>`
    select domain from factors_domains where account_id is not null and web_last_visit > now() - interval '90 days'
      and (crm_checked_at is null or crm_checked_at < now() - interval '20 hours')`.execute(db);
  try {
    report.crm = await refreshCrm(db, graphed, crmTargets.rows.map((r) => r.domain));
  } catch (e) {
    report.notes.push(`HubSpot refresh failed: ${(e as Error).message.slice(0, 200)}`);
  }

  // 4 — gate
  if (!opts.skipGate) report.gate = await runGate(db, graphed, { log });

  report.finishedAt = new Date().toISOString();
  await db.insertInto("app_settings").values({ key: "factors_last_run", value: JSON.stringify(report) }).onConflict((oc) => oc.column("key").doUpdateSet({ value: JSON.stringify(report), updated_at: new Date() })).execute();
  return report;
}
