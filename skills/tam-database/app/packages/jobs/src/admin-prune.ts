import { parseArgs } from "node:util";
import type { Kysely } from "kysely";
import type { Database } from "@app/core/db/types";
import { pruneApply, pruneDryRun, vacuumAnalyze } from "@app/core/tam/prune-jobs";

// npm run admin -- prune-jobs --dry-run [--created-by a,b]        report only (all creators are counted; --created-by marks what --apply would touch)
// npm run admin -- prune-jobs --apply [--created-by a,b] [--batch 500] [--max-batches N] [--no-vacuum]
// Default --created-by is instagram-new-stores (the looped job). Resumable: re-run to continue.
export async function runPruneJobs(db: Kysely<Database>, argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { "dry-run": { type: "boolean" }, apply: { type: "boolean" }, "created-by": { type: "string" }, batch: { type: "string" }, "max-batches": { type: "string" }, "no-vacuum": { type: "boolean" }, step: { type: "string" } } });
  const log = (m: string) => console.error(`[prune-jobs] ${m}`);
  if (!!values["dry-run"] === !!values.apply) throw new Error("pass exactly one of --dry-run, --apply");
  const createdBy = (values["created-by"] ?? "instagram-new-stores").split(",").map((s) => s.trim()).filter(Boolean);
  if (values["dry-run"]) {
    const r = await pruneDryRun(db, { step: values.step ? Number(values.step) : undefined, log });
    const { rows: _rows, ...summary } = r;
    console.log(JSON.stringify({ applyWouldTouchCreators: createdBy, ...summary }, null, 2));
    return;
  }
  const res = await pruneApply(db, { createdBy, batch: values.batch ? Number(values.batch) : 500, maxBatches: values["max-batches"] ? Number(values["max-batches"]) : undefined, log });
  if (!values["no-vacuum"]) await vacuumAnalyze(db, log);
  console.log(JSON.stringify(res, null, 2));
}
