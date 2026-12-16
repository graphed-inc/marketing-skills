import { parseArgs } from "node:util";
import { Graphed } from "@graphed-inc/sdk";
import { destroyDb, getDb } from "@app/core";
import { GROUPS, type Group } from "@app/core/tam/adapters";
import { approveJob, jobReport, planEnrichment, reparseAdapter, resumeJob, runJob, settleBilling } from "@app/core/tam/enrichment";
import { checkPrices } from "@app/core/tam/prices";
import { getSegment } from "@app/core/tam/segments";
import { parseFilters, searchAccounts } from "@app/core/tam/query";

// Admin enrichment commands. Paid calls only happen in `run`/`resume`, only for an
// approved job, and only while the kill switch, job cap and daily/monthly limits allow.
// Run locally under `graphed dev run -- npm run enrich -- <cmd>` (injects Tools creds),
// or in the cloud with `graphed exec -- npm run enrich -- <cmd>`.
//
//   prices                                    live catalog vs coded prices
//   plan   --groups brand_age,revenue (--accounts 1,2 | --domains a.com,b.com | --segment slug [--limit 10])
//          [--stage trial_1|trial_10|batch] [--by <name>] [--force]
//   approve --job N --cap 0.05 --by "<name>" --text "<their words>"
//   run --job N [--concurrency 2] [--wait 600]
//   resume --job N
//   settle
//   report --job N
//   reparse --adapter serper_amazon            re-parse stored results with the current parser (free)
const [cmd, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
  args: rest,
  options: {
    groups: { type: "string" }, accounts: { type: "string" }, domains: { type: "string" }, segment: { type: "string" },
    limit: { type: "string" }, stage: { type: "string" }, by: { type: "string" }, force: { type: "boolean", default: false },
    job: { type: "string" }, cap: { type: "string" }, text: { type: "string" }, concurrency: { type: "string" }, wait: { type: "string" }, adapter: { type: "string" },
  },
});

const out = (x: unknown) => console.log(JSON.stringify(x, null, 2));

async function main(): Promise<void> {
  const db = getDb();
  const graphed = new Graphed();
  switch (cmd) {
    case "prices":
      out(await checkPrices(graphed.tools));
      break;
    case "plan": {
      const groups = (values.groups ?? "").split(",").filter(Boolean) as Group[];
      if (graphed.isConfigured()) {
        const prices = await checkPrices(graphed.tools);
        const changed = prices.filter((p) => p.changed);
        if (changed.length) {
          out({ blocked: "catalog price differs from the coded price — update the adapter and re-estimate before planning", changed });
          process.exitCode = 3;
          break;
        }
      } else {
        console.log("(Graphed runtime not configured here — skipped live price check; run under `graphed dev run` before approval.)");
      }
      let ids: string[] = [];
      if (values.accounts) ids = values.accounts.split(",");
      else if (values.domains) {
        const rows = await db.selectFrom("accounts").select("id").where("domain", "in", values.domains.split(",").map((d) => d.trim().toLowerCase())).execute();
        ids = rows.map((r) => r.id);
      } else if (values.segment) {
        const seg = await getSegment(db, values.segment);
        if (!seg) throw new Error(`segment ${values.segment} not found`);
        const parsed = parseFilters(seg.filters as Record<string, unknown>);
        if (!parsed.ok) throw new Error(parsed.error);
        const res = await searchAccounts(db, parsed.filters, 1, Math.min(Number(values.limit ?? 10), 200));
        ids = res.rows.map((r) => r.id);
      }
      const plan = await planEnrichment(db, { accountIds: ids, groups, createdBy: values.by ?? "admin", stage: (values.stage ?? "batch") as "batch", force: values.force });
      out({
        jobId: plan.jobId,
        groups: plan.groups.map((g) => GROUPS[g].label),
        accounts: plan.accounts,
        freshCalls: plan.fetchCalls,
        reusedCalls: plan.cachedCalls,
        estimatedUsd: plan.estUsd,
        worstCaseUsd: plan.maxUsd,
        byAdapter: plan.byAdapter,
        perAccount: plan.perAccount,
        excluded: plan.excluded,
        next: `approve with: npm run enrich -- approve --job ${plan.jobId} --cap <usd> --by "<name>" --text "<their words>"`,
      });
      break;
    }
    case "approve": {
      const r = await approveJob(db, values.job!, { capUsd: Number(values.cap), by: values.by ?? "", approvalText: values.text ?? "" });
      out(r);
      break;
    }
    case "run":
      out(await runJob(db, graphed.tools, values.job!, { concurrency: Number(values.concurrency ?? 2), waitSeconds: Number(values.wait ?? 600), log: console.log }));
      break;
    case "resume":
      out(await resumeJob(db, graphed.tools, values.job!, { waitSeconds: Number(values.wait ?? 600), log: console.log }));
      break;
    case "settle":
      out({ settled: await settleBilling(db, graphed.tools) });
      break;
    case "report":
      out(await jobReport(db, values.job!));
      break;
    case "reparse":
      out(await reparseAdapter(db, values.adapter ?? ""));
      break;
    default:
      console.log("commands: prices | plan | approve | run | resume | settle | report | reparse");
  }
  await destroyDb();
}

main().catch(async (e) => {
  console.error(e);
  await destroyDb();
  process.exit(1);
});
