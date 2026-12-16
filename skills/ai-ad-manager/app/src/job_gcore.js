"use strict";

// Daily core-campaign run — the cron entry point (graphed.yaml → jobs.gads-core-daily).
//
// READS ONLY. It records alerts, weekly recommendations (Mondays) and
// negative-keyword proposals in Postgres. It never writes to Google Ads: a
// proposal reaches the account only when a person approves it from the digest
// link or /gads-core.html, and that apply runs in the web service.
//
// Reporting is the same split as the Meta pauser: this job records, and
// bin/gcore-report.js renders the digest for whatever chat channel you post to.
//
// Env: GCORE_TRIGGER (cron|manual), GCORE_WEEKLY=true forces the weekly section.

const gcore = require("./gcore");
const gdb = require("./gcore_db");
const db = require("./db");

async function main() {
  await require("./graphed_conn").ensure(); // the Meta / Google connection picked in the app
  const trigger = process.env.GCORE_TRIGGER || "cron";
  if (!db.enabled()) throw new Error("DATABASE_URL missing — gcore needs Postgres to hold proposals");

  const last = await gdb.lastFinishedRun();
  const run = await gdb.startRun({ trigger, batchKey: gcore.newBatchKey() });
  console.log(`[gads-core] run ${run.id} starting · trigger=${trigger} · changes since ${last ? last.started_at.toISOString() : "7 days ago"}`);

  try {
    const result = await gcore.run({
      sinceIso: last ? last.started_at.toISOString() : null,
      priorNegativeKeys: await gdb.priorNegativeKeys(),
      reportedDisapprovedIds: await gdb.reportedDisapprovedIds(),
      weekly: process.env.GCORE_WEEKLY === "true" ? true : undefined,
    });
    await gdb.insertProposals(run.id, result.proposals);
    await gdb.finishRun(run.id, {
      alerts: result.alerts,
      weekly: result.weekly,
      stats: {
        negatives: result.negativeStats,
        proposed: result.proposals.length,
        disapprovedAdIds: result.disapprovedAdIds,
        landingPagesChecked: result.landingPagesChecked,
        campaigns: result.campaigns,
        errors: result.errors,
      },
      error: null,
    });
    console.log(
      `[gads-core] run ${run.id} done · ${result.alerts.length} alerts · ${result.proposals.length} negatives proposed` +
        `${result.weekly ? ` · ${result.weekly.recs.length} weekly recs` : ""}${result.errors.length ? ` · ${result.errors.length} partial errors` : ""}`
    );
  } catch (err) {
    await gdb.finishRun(run.id, { alerts: [], weekly: null, stats: null, error: err.message });
    throw err;
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[gads-core] FAILED:", err);
    process.exit(1);
  });
