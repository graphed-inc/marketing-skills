import { parseArgs } from "node:util";
import { Graphed } from "@graphed-inc/sdk";
import { destroyDb, getDb } from "@app/core";
import { applyOpenerPreview, runOpeners } from "@app/core/tam/openers";

// Model-written opening lines (core/tam/openers.ts). Opus 5.5 via the Graphed OpenRouter proxy, ~1–2¢ a line, $3 cap a run.
//   npm run openers -- --top 50 --dry-run     drafts only → app_settings.opener_preview
//   npm run openers -- --top 50               saves them on the accounts (shown on the account page)
//   npm run openers -- --ids 123,456          rewrite specific accounts
//   npm run openers -- --top 1000 --missing-only --cap 15 --concurrency 4   fill every /top account without a fresh line
//   npm run openers -- --apply-preview        save the last dry run's drafts exactly as reviewed (no model call)
const { values } = parseArgs({ options: { top: { type: "string" }, ids: { type: "string" }, "dry-run": { type: "boolean" }, "apply-preview": { type: "boolean" }, "missing-only": { type: "boolean" }, cap: { type: "string" }, concurrency: { type: "string" } } });

try {
  if (values["apply-preview"]) await applyOpenerPreview(getDb());
  else await runOpeners(getDb(), new Graphed(), {
    top: values.top ? Number(values.top) : 50,
    ids: values.ids ? values.ids.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    dryRun: !!values["dry-run"],
    missingOnly: !!values["missing-only"],
    capUsd: values.cap ? Number(values.cap) : undefined,
    concurrency: values.concurrency ? Number(values.concurrency) : undefined,
  });
} finally {
  await destroyDb();
}
