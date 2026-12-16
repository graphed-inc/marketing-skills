import { parseArgs } from "node:util";
import { Graphed } from "@graphed-inc/sdk";
import { sql } from "kysely";
import { destroyDb, getDb } from "@app/core";
import type { Group } from "@app/core/tam/adapters";
import { approveJob, planEnrichment, runJob } from "@app/core/tam/enrichment";
import { checkPrices } from "@app/core/tam/prices";

// Test-enrichment driver: small batches (10–25 accounts) up to 1,000 test accounts in total, before any
// full-scale enrichment is approved.
//
// Each batch is its own plan → approve (the approver's words verbatim via --approval / --by, cap = the plan's
// worst case) → run.
// Accounts are drawn from signal-hit accounts in three strata (Shopify ecom, other ecom, SaaS), in a
// stable pseudo-random order (md5 of domain), never re-using an account already in a trial job.
// Stops on: the 1,000-account ceiling, a failure rate above --max-fail, actual spend above 1.5× the
// estimate, or any budget stop from the runner (job cap, daily/monthly limit, kill switch).
//
//   npm run trial -- --stratum shopify --batch 10 --batches 1 --by "<name>" --approval "<their words>"
//   npm run trial -- --stratum all --batch 25 --batches 8 --by "<name>" --approval "<their words>"
//   npm run trial -- --status
const MARKER = "trial";
const MAX_ACCOUNTS = 1000;

const STRATA = {
  shopify: {
    where: sql`tam_segment = 'ecommerce' and lower(platform) like '%shopify%'`,
    groups: ["competitor_tech", "firmographics", "marketplace", "international", "brand_age", "revenue"] as Group[],
  },
  ecom_other: {
    where: sql`tam_segment = 'ecommerce' and coalesce(lower(platform), '') not like '%shopify%'`,
    groups: ["competitor_tech", "firmographics", "marketplace", "international", "brand_age", "revenue"] as Group[],
  },
  saas: {
    where: sql`tam_segment = 'saas'`,
    groups: ["competitor_tech", "firmographics"] as Group[],
  },
} as const;
type Stratum = keyof typeof STRATA;

const { values } = parseArgs({
  options: {
    stratum: { type: "string", default: "all" },
    batch: { type: "string", default: "25" },
    batches: { type: "string", default: "1" },
    concurrency: { type: "string", default: "5" },
    "max-fail": { type: "string", default: "0.4" },
    status: { type: "boolean", default: false },
    by: { type: "string" },
    approval: { type: "string" },
  },
});

const out = (x: unknown) => console.log(JSON.stringify(x, null, 2));
const db = getDb();

async function trialAccountCount(): Promise<number> {
  const r = await sql<{ n: string }>`
    select count(distinct a) as n from enrichment_jobs, unnest(account_ids) a where created_by = ${MARKER}`.execute(db);
  return Number(r.rows[0].n);
}

async function status() {
  const jobs = await db
    .selectFrom("enrichment_jobs")
    .select(["id", "status", "est_usd", "max_usd", "cap_usd", "report", sql<number>`cardinality(account_ids)`.as("accounts")])
    .where("created_by", "=", MARKER)
    .orderBy("id")
    .execute();
  const spend = await sql<{ settled: string; pending: string }>`
    select coalesce(sum(r.billed_usd) filter (where r.billing_settled), 0) settled,
           coalesce(sum(r.max_usd) filter (where not r.billing_settled), 0) pending
    from provider_runs r join enrichment_jobs j on j.id = r.first_job_id where j.created_by = ${MARKER}`.execute(db);
  return { trialAccounts: await trialAccountCount(), ceiling: MAX_ACCOUNTS, jobs: jobs.length, spend: spend.rows[0], lastJobs: jobs.slice(-5).map((j) => ({ id: j.id, status: j.status, accounts: j.accounts, est: j.est_usd })) };
}

async function nextAccounts(stratum: Stratum, n: number): Promise<string[]> {
  const r = await sql<{ id: string }>`
    select id from accounts
    where hit_any_signal and not hosted_store and ${STRATA[stratum].where}
      and id not in (select unnest(account_ids) from enrichment_jobs where created_by = ${MARKER})
    order by md5(domain)
    limit ${n}`.execute(db);
  return r.rows.map((x) => x.id);
}

async function main(): Promise<void> {
  if (values.status) return out(await status());
  const batch = Number(values.batch);
  if (!(batch >= 10 && batch <= 25)) throw new Error("--batch must be 10–25 (test batches only).");
  const approvedBy = values.by?.trim();
  const approvalText = values.approval?.trim();
  if (!approvedBy || !approvalText) throw new Error('--by "<name>" and --approval "<their words>" are required: every paid batch records who approved it.');
  const strata: Stratum[] = values.stratum === "all" ? ["shopify", "ecom_other", "saas"] : [values.stratum as Stratum];
  if (strata.some((s) => !STRATA[s])) throw new Error(`--stratum must be all | ${Object.keys(STRATA).join(" | ")}`);
  const maxFail = Number(values["max-fail"]);
  const graphed = new Graphed();

  const changed = (await checkPrices(graphed.tools)).filter((p) => p.changed);
  if (changed.length) return out({ blocked: "catalog price differs from coded price", changed });

  for (let b = 0; b < Number(values.batches); b++) {
    const stratum = strata[b % strata.length];
    const room = MAX_ACCOUNTS - (await trialAccountCount());
    if (room < 10) { out({ stop: `trial ceiling reached (${MAX_ACCOUNTS} accounts)` }); break; }
    const ids = await nextAccounts(stratum, Math.min(batch, room));
    if (ids.length < 10) { out({ stop: `stratum ${stratum} has fewer than 10 unused accounts` }); break; }

    const plan = await planEnrichment(db, { accountIds: ids, groups: STRATA[stratum].groups, createdBy: MARKER, stage: "batch" });
    if (plan.fetchCalls === 0) { out({ batch: b + 1, stratum, job: plan.jobId, note: "nothing to buy — all covered" }); continue; }
    await approveJob(db, plan.jobId, { capUsd: plan.maxUsd, by: approvedBy, approvalText });
    const rep = await runJob(db, graphed.tools, plan.jobId, { concurrency: Number(values.concurrency), waitSeconds: 600, log: () => {} });

    const failRate = rep.items.freshCalls ? rep.items.failed / rep.items.freshCalls : 0;
    out({
      batch: b + 1, stratum, job: plan.jobId, accounts: rep.accounts, items: rep.items,
      usd: { est: rep.usd.estimated, actual: rep.usd.actualSettled, pendingWorst: rep.usd.pendingBillingWorstCase, perEnriched: rep.usd.perEnrichedAccount, trialTotalCommitted: rep.usd.cumulativeAllJobsCommitted },
      byProvider: rep.byProvider, stopReason: rep.stopReason,
    });
    if (rep.stopReason) { out({ stop: rep.stopReason }); break; }
    if (failRate > maxFail) { out({ stop: `failure rate ${(failRate * 100).toFixed(0)}% > ${maxFail * 100}%` }); break; }
    if (rep.usd.actualSettled > rep.usd.estimated * 1.5 + 0.01) { out({ stop: `actual $${rep.usd.actualSettled} > 1.5× estimate $${rep.usd.estimated}` }); break; }
  }
  out(await status());
}

main()
  .then(() => destroyDb())
  .catch(async (e) => {
    console.error(e);
    await destroyDb();
    process.exit(1);
  });
