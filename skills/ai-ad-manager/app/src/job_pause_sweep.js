"use strict";

// Daily pause sweep — the cron entry point (graphed.yaml → jobs.pause-sweep).
//
// This job PAUSES and RECORDS. It does not report: the chat digest is posted by
// the `/ad-pause` command (commands/ad-pause.md), which reads these results back
// through the app's API (bin/pause-report.js) and posts them.
//
// The split is deliberate. Pausing must be the reliable half — it cannot depend
// on a Mac being awake or a Claude connector being present in a headless run
// (both fail in practice). Reporting is the
// half that's allowed to be late, because the decisions are durable in Postgres
// and the dashboard shows them regardless.
//
// Runs harmlessly until armed: without PAUSER_LIVE=true it records the full hit
// list and touches no ads.

const pauser = require("./pauser");
const db = require("./db");

async function main() {
  await require("./graphed_conn").ensure(); // the Meta / Google connection picked in the app
  const trigger = process.env.PAUSE_SWEEP_TRIGGER || "cron";
  const cfg = pauser.config();
  console.log(
    `[pause-sweep] starting · trigger=${trigger} PAUSER_LIVE=${cfg.live} ` +
      `cap=${cfg.activeCap} maxPerRun=${cfg.maxPausesPerRun} db=${db.enabled()}`
  );

  let runRow = null;
  if (db.enabled()) {
    runRow = await db.startPauseRun({
      trigger,
      mode: cfg.live ? "live" : "dry-run",
      config: cfg,
    });
  }

  let result;
  try {
    result = await pauser.run({ actor: `pause-sweep:${trigger}` });
  } catch (err) {
    console.error(`[pause-sweep] evaluation failed: ${err.message}`);
    if (runRow) await db.finishPauseRun(runRow.id, { error: err.message });
    process.exitCode = 1;
    return;
  }

  const t = result.totals;
  console.log(
    `[pause-sweep] mode=${result.mode} active=${t.activeAds} proposed=${t.proposed} ` +
      `executed=${result.executed} skipped=${result.skipped} failed=${result.failed} ` +
      `deferred=${t.deferred} spared=${t.sparedByGuardrail} freed14d=$${t.spendFreed14}`
  );
  if (t.dataStale) console.log(`[pause-sweep] HELD: ${t.dataStale}`);
  for (const d of result.decisions) {
    console.log(
      `  [${d.rule}] ${d.adName || d.adId} (${d.adSetName}) — ` +
        `${d.executed ? "PAUSED" : d.error ? `ERROR ${d.error}` : d.skipped || "not armed"}`
    );
  }

  if (runRow) {
    try {
      await db.recordPauseDecisions(runRow.id, result.decisions);
    } catch (e) {
      console.error(`[pause-sweep] failed to record decisions: ${e.message}`);
    }
  }

  if (runRow) {
    await db.finishPauseRun(runRow.id, {
      mode: result.mode,
      totals: t,
      executed: result.executed,
      failed: result.failed,
      skipped: result.skipped,
      error: null,
    });
    console.log(`[pause-sweep] run ${runRow.id} recorded — /ad-pause will report it`);
  }
  console.log("[pause-sweep] done");
}

main()
  .then(() => process.exit(process.exitCode || 0))
  .catch((err) => {
    console.error("[pause-sweep] fatal:", err.message);
    process.exit(1);
  });
