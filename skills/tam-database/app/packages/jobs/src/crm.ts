import { parseArgs } from "node:util";
import { Graphed } from "@graphed-inc/sdk";
import { destroyDb, getDb } from "@app/core";
import { syncDealCompetitors } from "@app/core/tam/crm-deals";
import { syncIntegrationGaps } from "@app/core/tam/integration-gaps";
import { syncCallIntel } from "@app/core/tam/call-intel";
import { aeConfig, syncCrmLifecycle } from "@app/core/tam/crm-lifecycle";
import { checkChampions } from "@app/core/tam/money-titles";
import { refreshWhyNow } from "@app/core/tam/priority";
import { syncHubspotNames } from "@app/core/tam/names";
import { syncSignups } from "@app/core/tam/signups";

// HubSpot lifecycle stage, last contacted and company owner → accounts, then each deal's competitor_used →
// competitor tech + win-back state. Free (warehouse).
//   npm run crm                                          also the scheduled crm-daily job
//   npm run crm -- --ae-teams 111111,222222              which HubSpot teams count as AEs (then syncs)
//   npm run crm -- --ae-include 123 --ae-exclude 456     single owners in/out of the AE list (then syncs)
// Then call intel from recorded-call notes + deal / contact "how heard" summaries (model reads, $2/run, $15/month cap) and the
// monthly re-check of customer buyer-side contacts who moved company (GetLeads, ~free).
//   npm run crm -- --only calls --all-notes --max-usd 8   backfill every recorded-call note, not just the last 21 days
//   npm run crm -- --only calls --limit 25                 sample run
//   npm run crm -- --only calls --all-notes --sources lost_deal --limit 25   sample of the real-lost-reason read
//   --month-cap 40                                         raise the $15/month call-intel cap for one run (only with an admin's OK)
//   npm run crm -- --only champions
//   npm run crm -- --only signups [--dry-run]           free sign-ups + what the product wrote on them (HubSpot)
//   npm run crm -- --only names                         HubSpot names for accounts whose sheet name is a tagline
//   npm run crm -- --only lifecycle                     stage, owner, last contacted only (the hourly crm-hourly job)
// Integration gaps (free) run after the deal sync and again after call intel; `npm run crm -- --only gaps` runs just that.
const { values } = parseArgs({ options: {
  "ae-teams": { type: "string" }, "ae-include": { type: "string" }, "ae-exclude": { type: "string" },
  only: { type: "string" }, "stale-days": { type: "string" }, "all-notes": { type: "boolean", default: false }, "max-usd": { type: "string" }, limit: { type: "string" },
  sources: { type: "string" }, "month-cap": { type: "string" }, "dry-run": { type: "boolean", default: false },
} });
const db = getDb();
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
try {
  if (values["ae-teams"] || values["ae-include"] || values["ae-exclude"]) {
    const cur = await aeConfig(db);
    const next = {
      teams: values["ae-teams"] ? list(values["ae-teams"]) : cur.teams,
      include: values["ae-include"] ? list(values["ae-include"]) : cur.include,
      exclude: values["ae-exclude"] ? list(values["ae-exclude"]) : cur.exclude,
    };
    const value = JSON.stringify(next);
    await db.insertInto("app_settings").values({ key: "crm_ae", value }).onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
    log(`AE config: ${value}`);
  }
  const graphed = new Graphed();
  const only = values.only;
  if (!only) {
    console.log(JSON.stringify(await syncCrmLifecycle(db, graphed, { log }), null, 2));
    console.log(JSON.stringify(await syncDealCompetitors(db, graphed, { log }), null, 2));
    console.log(JSON.stringify(await syncIntegrationGaps(db, graphed, { log }), null, 2)); // free; deal field + lost reasons
    console.log(JSON.stringify(await syncHubspotNames(db, graphed, { log }), null, 2)); // free; readable names
    // Free sign-ups + what the product wrote on them; free (warehouse). Never fails the job.
    console.log(JSON.stringify(await syncSignups(db, graphed, { log }).catch((e) => ({ signupsFailed: (e as Error).message })), null, 2));
  }
  if (only === "signups") console.log(JSON.stringify(await syncSignups(db, graphed, { log, dryRun: values["dry-run"] }), null, 2));
  if (only === "names") console.log(JSON.stringify(await syncHubspotNames(db, graphed, { log }), null, 2));
  if (!only || only === "calls") {
    const r = await syncCallIntel(db, graphed, {
      sinceDays: values["all-notes"] ? null : 21, maxUsd: values["max-usd"] ? Number(values["max-usd"]) : undefined, limit: values.limit ? Number(values.limit) : undefined, log,
      sources: values.sources ? list(values.sources) : undefined, monthCapUsd: values["month-cap"] ? Number(values["month-cap"]) : undefined,
    });
    console.log(JSON.stringify(r, null, 2));
    console.log(JSON.stringify(await syncIntegrationGaps(db, graphed, { log }), null, 2)); // again: call intel just wrote new lost reasons
  }
  // Hourly in business hours (crm-hourly): an AE claiming an account in HubSpot drops it from /top within
  // ~2 hours (warehouse sync ≤1 h + this), not the next morning. Lifecycle, owner and last-contacted only; free.
  if (only === "lifecycle") console.log(JSON.stringify(await syncCrmLifecycle(db, graphed, { log }), null, 2));
  if (only === "gaps") console.log(JSON.stringify(await syncIntegrationGaps(db, graphed, { log }), null, 2));
  if (!only || only === "champions") console.log(JSON.stringify(await checkChampions(db, graphed, { log, staleDays: values["stale-days"] ? Number(values["stale-days"]) : undefined }), null, 2));
  // Stored why-now score for the why_now sort and /top; `npm run crm -- --only why_now` runs just this.
  if (!only || only === "why_now") console.log(JSON.stringify(await refreshWhyNow(db, { log }), null, 2));
} finally {
  await destroyDb();
}
