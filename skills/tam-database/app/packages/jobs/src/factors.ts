import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { sql } from "kysely";
import { Graphed } from "@graphed-inc/sdk";
import { destroyDb, getDb } from "@app/core";
import { refreshWhyNow } from "@app/core/tam/priority";
import { verifyTopEmails } from "@app/core/tam/email-verify";
import { REPORT_PREFIX, ingestReportDay, parseReport } from "@app/core/tam/factors";
import { LINKEDIN_BACKFILL_KEY, LINKEDIN_PREFIX, ingestPendingImpressions, parseBackfill, parseImpressionReport } from "@app/core/tam/ad-impressions";
import { reviewCandidate, runGate } from "@app/core/tam/factors-gate";
import { runFactorsDaily } from "@app/core/tam/factors-run";
import { sweepMoneyTitles } from "@app/core/tam/money-titles";
import { collectFunding, collectHubspot, collectSalesCalls, collectStoreLeads, dryRunSalesCalls, recheckStoreAdds, runProspects } from "@app/core/tam/prospect-sources";
import { refreshStoreSignals } from "@app/core/tam/store-signals";
import { refreshAllStores } from "@app/core/tam/store-refresh";
import { refreshContacts, sweepFounders } from "@app/core/tam/contacts-refresh";
import { saveSegment } from "@app/core/tam/segments";
import type { Filters } from "@app/core/tam/query";
import { storageConfigured, uploadText } from "@app/core/storage";

// Factors.ai → TAM (optional integration).
//
//   npm run factors                                   the daily run (also the scheduled job)
//   npm run factors -- daily --max-journey 20         same, with a smaller journey budget
//   npm run factors -- upload --file r.json --day 2026-11-02     put a report file in project storage
//                                                     (under `graphed dev run`; the daily run ingests it)
//   npm run factors -- ingest --file r.json --day 2026-11-02     ingest straight into this DATABASE_URL
//   npm run factors -- backfill --limit 200           queue TAM accounts that the TAM sheet says visited
//                                                     (Website visit flag) for a first journey sync
//   npm run factors -- gate                           run only the ICP gate
//   npm run factors -- review --domain x.com --approve|--reject --by <name> [--note "…"]
//   npm run factors -- segments --by <name>            create/refresh the saved Factors target lists
//   npm run factors -- set --pacing-ms 6000 --journey-cap 900      journey pacing / daily cap (app_settings)
//   npm run factors -- prospects --daily           other sources (also the prospects-daily job): funding feed
//                                                     daily, HubSpot + Store Leads collected weekly, then the gate
//   npm run factors -- prospects --collect hubspot,storeleads,funding [--max 200]   collect now, gate up to --max
//   npm run factors -- prospects --collect sales-call --dry-run   sales_call source (HubSpot companies we had a recorded sales call with, not in the TAM): counts what would be queued and gated, writes nothing
//   npm run factors -- store-signals [--max 3000]     growth signals for new Store Leads stores (also in --daily)
//   npm run factors -- verify-emails [--max N] [--dry-run]   MillionVerifier on Top-account contacts (also in daily)
//   npm run factors -- why-now                        recompute the stored why-now score (also at the end of daily, prospects --daily, crm)
//   npm run factors -- store-refresh [--max 20000] [--dry-run]   all ecom stores via Store Leads bulk (also in prospects --daily)
//   npm run factors -- contacts-refresh [--max 1000] [--dry-run]  monthly "still there?" check + fresh contacts (also in --daily)
//   npm run factors -- founders [--max 60000] [--dry-run]         founder / owner contacts for $2–10M ecom (also in --daily)
//   npm run factors -- money-titles [--max 30000]     GetLeads sweep for buyer titles who just started (money-titles.ts, also in --daily)
//   npm run factors -- recheck-stores                 one-off: Store Leads stores added before the US/CA + scale rules
//   npm run factors -- linkedin-upload --file r.json --day 2026-11-09    put a LinkedIn impressions pull in storage
//   npm run factors -- linkedin-upload --file backfill.json --backfill   the one-off 3-day-chunk backfill file
//   npm run factors -- linkedin-ingest [--reingest]   ingest LinkedIn impressions files now (the daily run does this too)
//   npm run factors -- status
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    file: { type: "string" }, day: { type: "string" }, limit: { type: "string", default: "200" },
    "max-journey": { type: "string" }, domain: { type: "string" }, approve: { type: "boolean", default: false },
    reject: { type: "boolean", default: false }, by: { type: "string", default: "admin" }, note: { type: "string" },
    "pacing-ms": { type: "string" }, "journey-cap": { type: "string" }, "auto-add": { type: "string" },
    collect: { type: "string" }, backfill: { type: "boolean", default: false }, reingest: { type: "boolean", default: false }, max: { type: "string" }, daily: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, "store-pages": { type: "string" }, "stale-days": { type: "string" },
  },
});
const cmd = positionals[0] ?? "daily";
const db = getDb();
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

/** The saved Factors target lists. Exclusions are built into every filter. */
export const FACTORS_SEGMENTS: { name: string; description: string; filters: Filters }[] = [
  { name: "Factors: warm TAM, not being worked", description: "Visited in the last 30 days, no open deal, nobody has contacted them in 30 days. Highest intent first.", filters: { visited_within_days: 30, no_open_deal: true, not_contacted_days: 30, sort: "intent" } },
  { name: "Factors: pricing, demo or compare in 14 days", description: "Viewed pricing, the demo page, a comparison page, started sign-up, or landed on any /ads page (comparison and pricing ads weigh most) in the last 14 days.", filters: { visited_within_days: 14, viewed: ["pricing", "demo", "compare", "signup", "compare_ad", "ads_lp"], sort: "intent" } },
  { name: "Factors: competitor comparison readers", description: "Read a comparison / competitor page in the last 90 days — competitor switcher audience.", filters: { visited_within_days: 90, viewed: ["compare", "compare_ad"], sort: "last_visit" } },
  { name: "Factors: new from Factors (approved)", description: "Accounts the Factors ICP gate found and added to the TAM automatically (auto-add).", filters: { from_factors: true, sort: "last_visit" } },
  { name: "New accounts found automatically", description: "Every account the ICP gate added on its own: Factors visitors, HubSpot companies missing from the sheet, new Store Leads stores, funding announcements.", filters: { found_by: ["factors", "hubspot", "storeleads_new", "funding", "sales_call"], sort: "updated" } },
  { name: "Raised in the last 12 months", description: "Latest funding round within a year (Apollo / funding announcements). Young companies' revenue lags; a raise is the stand-in.", filters: { raised_within_days: 365, sort: "revenue_desc" } },
  { name: "Growing fast (headcount +20% in 12 months)", description: "Headcount up 20%+ over 12 months (Apollo, LinkedIn-derived). Growth outruns the revenue estimate.", filters: { headcount_growth_min: 0.2, sort: "revenue_desc" } },
  { name: "Factors: surging", description: "2+ sessions in the last 7 days at twice their prior rate.", filters: { trend: ["surging", "new"], sort: "intent" } },
  { name: "Factors: went dark", description: "3+ sessions 30–90 days ago and nothing since — re-engagement audience.", filters: { trend: ["dark"], sort: "last_visit" } },
  { name: "Factors: free app, no pipeline", description: "Used the product in the last 90 days and has no open deal — CS / product-led queue, not outbound.", filters: { app_within_days: 90, no_open_deal: true, sort: "intent" } },
  { name: "Factors: prospect-guide viewers", description: "Opened a personalized /prospect-guide page in the last 30 days — proof an outbound touch landed.", filters: { visited_within_days: 30, viewed: ["prospect_guide"], sort: "last_visit" } },
  { name: "Factors: ecom $5M+ visited in 30 days (ad audience)", description: "E-commerce over $5M that visited in the last 30 days — for Meta/Primer pushes (dry run + approval first).", filters: { segment: "ecommerce", revenue_min: 5_000_000, visited_within_days: 30, sort: "revenue_desc" } },
];

async function main() {
  switch (cmd) {
    case "daily": {
      const r = await runFactorsDaily(db, new Graphed(), { log, maxJourney: values["max-journey"] ? Number(values["max-journey"]) : undefined });
      console.log(JSON.stringify(r, null, 2));
      await refreshWhyNow(db, { log }); // visits feed the stored why-now score
      // New Top accounts → verify their contacts' emails (~$0.00046 each, $5/month cap). Never fails the job.
      await verifyTopEmails(db, new Graphed(), { log }).catch((e) => log(`email verify failed: ${(e as Error).message}`));
      break;
    }
    case "upload": {
      if (!values.file || !values.day) throw new Error("--file and --day are required");
      if (!storageConfigured()) throw new Error("project storage not configured — run under `graphed dev run`");
      const raw = readFileSync(values.file, "utf8");
      parseReport(raw); // fail before uploading something that isn't a report
      await uploadText(`${REPORT_PREFIX}${values.day}.json`, raw);
      log(`uploaded ${values.file} → ${REPORT_PREFIX}${values.day}.json`);
      break;
    }
    case "linkedin-upload": {
      if (!values.file || (!values.day && !values.backfill)) throw new Error("--file and --day (or --backfill) are required");
      if (!storageConfigured()) throw new Error("project storage not configured — run under `graphed dev run`");
      const raw = readFileSync(values.file, "utf8");
      const key = values.backfill ? LINKEDIN_BACKFILL_KEY : `${LINKEDIN_PREFIX}${values.day}.json`;
      const n = values.backfill ? parseBackfill(raw).length + " windows" : parseImpressionReport(raw).length + " companies"; // fail before uploading junk
      await uploadText(key, raw);
      log(`uploaded ${values.file} (${n}) → ${key}`);
      break;
    }
    case "linkedin-ingest": {
      console.log(JSON.stringify(await ingestPendingImpressions(db, { days: 30, reingest: values.reingest, log }), null, 2));
      break;
    }
    case "ingest": {
      if (!values.file || !values.day) throw new Error("--file and --day are required");
      console.log(await ingestReportDay(db, values.day, readFileSync(values.file, "utf8"), null));
      break;
    }
    case "backfill": {
      const r = await sql`
        insert into factors_domains (domain, account_id, first_seen, last_seen, gate_status)
        select a.domain, a.id, null::date, null::date, 'tam' from accounts a
        where a.tam_status = 'active' and a.sig_website_visit is true
          and not exists (select 1 from factors_domains f where f.domain = a.domain)
        order by a.revenue_annual_usd desc nulls last
        limit ${Number(values.limit)}
        on conflict (domain) do nothing`.execute(db);
      log(`queued ${r.numAffectedRows ?? 0} TAM accounts for a first journey sync (runs inside the daily budget)`);
      break;
    }
    case "gate":
      console.log(JSON.stringify(await runGate(db, new Graphed(), { log }), null, 2));
      break;
    case "review": {
      if (!values.domain || values.approve === values.reject) throw new Error("--domain and exactly one of --approve/--reject");
      await reviewCandidate(db, values.domain, values.approve ? "approve" : "reject", values.by!, values.note);
      log(`${values.domain}: ${values.approve ? "approved" : "rejected"}`);
      break;
    }
    case "segments": {
      for (const s of FACTORS_SEGMENTS) {
        const r = await db.transaction().execute((trx) => saveSegment(trx, { ...s, by: values.by! }));
        log(`segment ${r.slug} v${r.version}`);
      }
      break;
    }
    case "set": {
      const set = async (key: string, value: unknown) => {
        await db.insertInto("app_settings").values({ key, value: JSON.stringify(value) }).onConflict((oc) => oc.column("key").doUpdateSet({ value: JSON.stringify(value), updated_at: new Date() })).execute();
        log(`${key} = ${JSON.stringify(value)}`);
      };
      if (values["pacing-ms"]) await set("factors_journey_pacing_ms", Math.max(1000, Number(values["pacing-ms"])));
      if (values["journey-cap"]) await set("factors_journey_daily_cap", Math.max(0, Number(values["journey-cap"])));
      if (values["auto-add"]) await set("factors_auto_add", values["auto-add"] === "true");
      break;
    }
    case "prospects": {
      const graphed = new Graphed();
      const want = new Set((values.collect ?? "").split(",").filter(Boolean));
      if (values.daily) {
        want.add("funding");
        const weekly = async (key: string) => {
          const last = (await db.selectFrom("app_settings").select("value").where("key", "=", key).executeTakeFirst())?.value as { at?: string } | undefined;
          return !last?.at || Date.now() - Date.parse(last.at) > 6 * 86400000;
        };
        if (await weekly("prospect_hubspot_collected")) want.add("hubspot");
        if (await weekly("prospect_sales_call_collected")) want.add("sales-call"); // free
        // New stores daily, not weekly: reach out first and fastest. The feed
        // resumes from its last run, so a daily pull is a handful of pages.
        want.add("storeleads");
        // Weekly look back over the whole 2-year window for stores that grew past the floor.
        if (await weekly("prospect_storeleads_resweep")) want.add("storeleads-resweep");
      }
      if (values["dry-run"]) {
        if (!want.has("sales-call") && !want.has("sales_call")) throw new Error("--dry-run is only for --collect sales-call");
        console.log(JSON.stringify(await dryRunSalesCalls(graphed, { db, log, limit: values.max ? Number(values.max) : undefined }), null, 2));
        break;
      }
      if (want.has("funding")) log(`funding: ${JSON.stringify(await collectFunding(db, graphed, log))}`);
      if (want.has("storeleads")) log(`storeleads_new: ${await collectStoreLeads(db, { maxPages: values["store-pages"] ? Number(values["store-pages"]) : undefined })} new candidates`);
      if (want.has("storeleads-resweep")) log(`storeleads_new re-sweep: ${await collectStoreLeads(db, { resweep: true })} new or re-opened candidates`);
      if (want.has("sales-call") || want.has("sales_call")) log(`sales_call: ${JSON.stringify(await collectSalesCalls(db, graphed, log))}`);
      if (want.has("hubspot")) log(`hubspot: ${await collectHubspot(db, graphed)} new candidates`);
      const reports = await runProspects(db, graphed, { max: values.max ? Number(values.max) : undefined, log });
      await db.insertInto("app_settings").values({ key: "prospects_last_run", value: JSON.stringify({ at: new Date().toISOString(), reports }) }).onConflict((oc) => oc.column("key").doUpdateSet({ value: JSON.stringify({ at: new Date().toISOString(), reports }), updated_at: new Date() })).execute();
      console.log(JSON.stringify(reports, null, 2));
      if (values.daily) {
        log(`store signals: ${JSON.stringify(await refreshStoreSignals(db, { log }))}`);
        log(`money titles: ${JSON.stringify(await sweepMoneyTitles(db, graphed, { log }))}`);
        // Every ecom store rechecked in Store Leads (weekly $5–75M or any why-now signal, monthly
        // otherwise; subscription, no per-call cost), contacts re-checked monthly (people who left removed, fresh ones
        // added) and founders found for $2–10M ecom (GetLeads, ~free). Each step logs and moves on if it fails.
        const step = async (name: string, fn: () => Promise<unknown>) => { try { log(`${name}: ${JSON.stringify(await fn())}`); } catch (e) { log(`${name} failed: ${(e as Error).message}`); } };
        await step("store refresh", () => refreshAllStores(db, { log }));
        await step("contacts refresh", () => refreshContacts(db, graphed, { log }));
        await step("founders", () => sweepFounders(db, graphed, { log }));
        await refreshWhyNow(db, { log }); // new stores, hires and funding move the stored why-now score
      }
      break;
    }
    case "verify-emails": {
      console.log(JSON.stringify(await verifyTopEmails(db, new Graphed(), { log, max: values.max ? Number(values.max) : undefined, dryRun: values["dry-run"] }), null, 2));
      break;
    }
    case "why-now": {
      console.log(JSON.stringify(await refreshWhyNow(db, { log }), null, 2));
      break;
    }
    case "store-signals": {
      console.log(JSON.stringify(await refreshStoreSignals(db, { max: values.max ? Number(values.max) : undefined, log }), null, 2));
      break;
    }
    case "store-refresh": {
      console.log(JSON.stringify(await refreshAllStores(db, { maxAccounts: values.max ? Number(values.max) : undefined, dryRun: values["dry-run"], log }), null, 2));
      break;
    }
    case "contacts-refresh": {
      console.log(JSON.stringify(await refreshContacts(db, new Graphed(), { maxAccounts: values.max ? Number(values.max) : undefined, staleDays: values["stale-days"] ? Number(values["stale-days"]) : undefined, dryRun: values["dry-run"], log }), null, 2));
      break;
    }
    case "founders": {
      console.log(JSON.stringify(await sweepFounders(db, new Graphed(), { maxDomains: values.max ? Number(values.max) : undefined, dryRun: values["dry-run"], log }), null, 2));
      break;
    }
    case "money-titles": {
      console.log(JSON.stringify(await sweepMoneyTitles(db, new Graphed(), { maxDomains: values.max ? Number(values.max) : undefined, staleDays: values["stale-days"] ? Number(values["stale-days"]) : undefined, log }), null, 2));
      break;
    }
    case "recheck-stores": {
      const r = await recheckStoreAdds(db, new Graphed(), log);
      console.log(JSON.stringify({ ...r, report: { igCalls: r.report.igCalls, igUsd: r.report.igUsd, notes: r.report.notes } }, null, 2));
      break;
    }
    case "status": {
      const gate = await sql`select gate_status, count(*)::int as n from factors_domains group by 1 order by 2 desc`.execute(db);
      const days = await sql`select to_char(min(day),'YYYY-MM-DD') as first, to_char(max(day),'YYYY-MM-DD') as last, count(*)::int as days, sum(domains)::int as domain_days from factors_report_days`.execute(db);
      const journey = await sql`select journey_status, count(*)::int as n from factors_domains group by 1`.execute(db);
      const last = await db.selectFrom("app_settings").select("value").where("key", "=", "factors_last_run").executeTakeFirst();
      console.log(JSON.stringify({ reportDays: days.rows[0], gate: gate.rows, journey: journey.rows, lastRun: last?.value ?? null }, null, 2));
      break;
    }
    default:
      throw new Error(`unknown command ${cmd}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => destroyDb());
