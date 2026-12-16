import { sql, type Kysely, type RawBuilder } from "kysely";
import type { Database } from "../db/types";

// Prune enrichment bookkeeping that provably bought and enriched nothing.
//
// Background: a (since fixed) re-plan loop in the daily Instagram step planned the same ~91 unreachable profiles
// ~20K times a day, leaving ~126K enrichment_jobs, ~22M enrichment_job_items and ~150K spend_approvals that made no calls.
//
// What references what (from the schema):
//   enrichment_job_items.job_id        -> enrichment_jobs.id   (deleted first)
//   provider_runs.first_job_id         -> enrichment_jobs.id   (a job that owns ANY run is kept; also a retry re-stamps first_job_id)
//   refresh_requests.job_id            -> enrichment_jobs.id   (a job a request points to is kept)
//   enrichment_jobs.approval_id        -> spend_approvals.id   (approval deleted last, only if no job still uses it)
//   app_settings instagram_backfill*.followerJobs lists job ids, write-only bookkeeping (nothing reads it back); it is trimmed to
//                                      the ids that still exist after pruning rather than being treated as a reason to keep a job.
//   jobReport() counts "fresh calls" as items with decision fetch whose provider run has first_job_id = this job; spend limits
//   and month-to-date spend are computed from provider_runs only, never from jobs, items or approvals, so pruning cannot change them.
//
// A job is prunable only if ALL hold:
//   1 status = 'done' and stage = 'batch' (never running/approved/paused/planned, account_request or factors_gate jobs)
//   2 no provider_runs row has first_job_id = job
//   3 no refresh_requests row points at it
//   4 its stored report shows items.freshCalls = 0 and usd.actualSettled = 0 (and has a report)
//   5 every item has outcome null or 'failed', and an item that references a provider run references one that FAILED
//     with nothing billed (billed_usd null/0, settled) and owned by a different job, or one that another
//     job owns, whatever its outcome: that job made and paid for the call, not this one. Items marked fresh/cached/shared/resumed/pending
//     never qualify.
// When unsure the job stays.

type DB = Kysely<Database>;

export const PRUNE_STAGE = "batch";

/** SQL boolean: job alias `j` is provably empty. Pure SQL fragment, shared by the dry run and the delete. */
export function prunablePredicate(j = "j"): RawBuilder<boolean> {
  const J = sql.raw(j);
  return sql<boolean>`(
    ${J}.status = 'done' and ${J}.stage = ${PRUNE_STAGE}
    and not exists (select 1 from provider_runs r where r.first_job_id = ${J}.id)
    and not exists (select 1 from refresh_requests q where q.job_id = ${J}.id)
    and ${J}.report is not null
    and coalesce((${J}.report #>> '{items,freshCalls}')::int, -1) = 0
    and coalesce((${J}.report #>> '{usd,actualSettled}')::numeric, -1) = 0
    and not exists (
      select 1 from enrichment_job_items i left join provider_runs r on r.id = i.provider_run_id
      where i.job_id = ${J}.id
        and not (
          (i.outcome is null or i.outcome = 'failed')
          and (i.provider_run_id is null
               or (r.status = 'failed' and coalesce(r.billed_usd, 0) = 0 and r.billing_settled and r.first_job_id is distinct from ${J}.id)
               -- a lookup another (kept) job made and paid for, which this job only pointed at; many looped jobs
               -- were kept for this alone. Deleting the pointer changes nothing: spend lives on provider_runs, which stays.
               or (r.first_job_id is not null and r.first_job_id <> ${J}.id))
        )
    )
  )`;
}

export type Verdict = "prunable" | "kept_status" | "kept_stage" | "kept_owns_provider_run" | "kept_refresh_request" | "kept_report_shows_calls_or_spend" | "kept_item_bought_or_enriched";

const VERDICT = sql<string>`case
  when j.status <> 'done' then 'kept_status:' || j.status
  when j.stage <> ${PRUNE_STAGE} then 'kept_stage:' || j.stage
  when exists (select 1 from provider_runs r where r.first_job_id = j.id) then 'kept_owns_provider_run'
  when exists (select 1 from refresh_requests q where q.job_id = j.id) then 'kept_refresh_request'
  when j.report is null or coalesce((j.report #>> '{items,freshCalls}')::int, -1) <> 0 or coalesce((j.report #>> '{usd,actualSettled}')::numeric, -1) <> 0 then 'kept_report_shows_calls_or_spend'
  when ${prunablePredicate("j")} then 'prunable'
  else 'kept_item_bought_or_enriched' end`;

export interface DryRunRow { created_by: string; day: string; verdict: string; jobs: number; items: number; approvals: number }
export interface DryRunReport {
  rows: DryRunRow[];
  prunable: { jobs: number; items: number; approvals: number };
  kept: { jobs: number };
  byCreator: Record<string, { jobs: number; items: number; approvals: number }>;
  byDay: Record<string, { jobs: number; items: number }>;
  keptByReason: Record<string, number>;
  /** exact: counted per job from the tables, no estimate */
  exact: true;
}

/** Read-only. Counts by created_by, day and verdict, scanning job-id ranges so no single query is huge. */
export async function pruneDryRun(db: DB, opts: { step?: number; log?: (m: string) => void } = {}): Promise<DryRunReport> {
  const step = opts.step ?? 5000;
  const log = opts.log ?? (() => {});
  const { min, max } = (await sql<{ min: string | null; max: string | null }>`select min(id)::text, max(id)::text from enrichment_jobs`.execute(db)).rows[0];
  const rows: DryRunRow[] = [];
  if (min && max) {
    for (let lo = Number(min); lo <= Number(max); lo += step) {
      const r = await sql<DryRunRow>`
        select j.created_by, to_char(j.created_at, 'YYYY-MM-DD') as day, ${VERDICT} as verdict,
          count(*)::int as jobs, coalesce(sum(ic.n), 0)::int as items, count(j.approval_id)::int as approvals
        from enrichment_jobs j
        left join lateral (select count(*) as n from enrichment_job_items i where i.job_id = j.id) ic on true
        where j.id >= ${lo} and j.id < ${lo + step}
        group by 1, 2, 3`.execute(db);
      rows.push(...r.rows);
      log(`scanned job ids ${lo}..${lo + step - 1}`);
    }
  }
  const rep: DryRunReport = { rows, prunable: { jobs: 0, items: 0, approvals: 0 }, kept: { jobs: 0 }, byCreator: {}, byDay: {}, keptByReason: {}, exact: true };
  const merge = (m: Record<string, { jobs: number; items: number; approvals?: number }>, k: string, x: DryRunRow) => {
    const e = (m[k] ??= { jobs: 0, items: 0, approvals: 0 });
    e.jobs += x.jobs; e.items += x.items; e.approvals = (e.approvals ?? 0) + x.approvals;
  };
  for (const x of rows) {
    if (x.verdict === "prunable") {
      rep.prunable.jobs += x.jobs; rep.prunable.items += x.items; rep.prunable.approvals += x.approvals;
      merge(rep.byCreator, x.created_by, x);
      merge(rep.byDay, `${x.created_by} ${x.day}`, x);
    } else {
      rep.kept.jobs += x.jobs;
      rep.keptByReason[x.verdict] = (rep.keptByReason[x.verdict] ?? 0) + x.jobs;
    }
  }
  return rep;
}

export interface PruneResult { jobs: number; items: number; approvals: number; batches: number; followerJobsTrimmed: number }

/**
 * Deletes in batches of `batch` job ids (ascending), one transaction each: lock + re-check the predicate, delete items,
 * then jobs, then approvals nobody references. Resumable: deleted jobs simply no longer match, so a re-run continues.
 */
export async function pruneApply(db: DB, opts: { createdBy: string[]; batch?: number; maxBatches?: number; log?: (m: string) => void }): Promise<PruneResult> {
  const log = opts.log ?? (() => {});
  const batch = opts.batch ?? 500;
  const out: PruneResult = { jobs: 0, items: 0, approvals: 0, batches: 0, followerJobsTrimmed: 0 };
  let cursor = "0";
  for (;;) {
    if (opts.maxBatches && out.batches >= opts.maxBatches) break;
    const ids = (await sql<{ id: string }>`
      select j.id::text as id from enrichment_jobs j
      where j.id > ${cursor}::bigint and j.created_by = any(${opts.createdBy}::text[]) and ${prunablePredicate("j")}
      order by j.id limit ${batch}`.execute(db)).rows.map((r) => r.id);
    if (!ids.length) break;
    cursor = ids[ids.length - 1];
    await db.transaction().execute(async (trx) => {
      // lock + re-check inside the transaction (a job someone resumed meanwhile is skipped)
      const locked = (await sql<{ id: string; approval_id: string | null }>`
        select j.id::text as id, j.approval_id::text as approval_id from enrichment_jobs j
        where j.id = any(${ids}::bigint[]) and ${prunablePredicate("j")} for update`.execute(trx)).rows;
      if (!locked.length) return;
      const lockedIds = locked.map((l) => l.id);
      const it = await sql`delete from enrichment_job_items where job_id = any(${lockedIds}::bigint[])`.execute(trx);
      const jb = await sql`delete from enrichment_jobs where id = any(${lockedIds}::bigint[])`.execute(trx);
      const approvalIds = locked.map((l) => l.approval_id).filter((a): a is string => a !== null);
      let ap = 0;
      if (approvalIds.length) {
        const r = await sql`delete from spend_approvals a where a.id = any(${approvalIds}::bigint[]) and not exists (select 1 from enrichment_jobs j where j.approval_id = a.id)`.execute(trx);
        ap = Number(r.numAffectedRows ?? 0);
      }
      out.items += Number(it.numAffectedRows ?? 0);
      out.jobs += Number(jb.numAffectedRows ?? 0);
      out.approvals += ap;
    });
    out.batches++;
    log(`batch ${out.batches}: through job ${cursor} — ${out.jobs} jobs, ${out.items} items, ${out.approvals} approvals deleted so far`);
  }
  out.followerJobsTrimmed = await trimFollowerJobs(db);
  log(`final: ${out.jobs} jobs, ${out.items} items, ${out.approvals} approvals deleted in ${out.batches} batches; followerJobs entries trimmed: ${out.followerJobsTrimmed}`);
  return out;
}

const STATE_KEYS = ["instagram_backfill", "instagram_backfill_young", "instagram_backfill_new"];

/** The instagram state keeps a write-only list of job ids it created; drop the ones that no longer exist. Skipped if the state changed meanwhile. */
export async function trimFollowerJobs(db: DB): Promise<number> {
  let trimmed = 0;
  for (const key of STATE_KEYS) {
    const row = (await sql<{ value: unknown; raw: string }>`select value, value::text as raw from app_settings where key = ${key}`.execute(db)).rows[0];
    const state = row?.value as { followerJobs?: string[] } | undefined;
    if (!row || !Array.isArray(state?.followerJobs) || state.followerJobs.length === 0) continue;
    const have = new Set<string>();
    const list = state.followerJobs;
    for (let i = 0; i < list.length; i += 5000) {
      const r = await sql<{ id: string }>`select id::text as id from enrichment_jobs where id = any(${list.slice(i, i + 5000)}::bigint[])`.execute(db);
      for (const x of r.rows) have.add(x.id);
    }
    const kept = list.filter((id) => have.has(String(id)));
    if (kept.length === list.length) continue;
    const res = await sql`update app_settings set value = jsonb_set(value, '{followerJobs}', ${JSON.stringify(kept)}::jsonb) where key = ${key} and value = ${row.raw}::jsonb`.execute(db);
    if (Number(res.numAffectedRows ?? 0) === 1) trimmed += list.length - kept.length;
  }
  return trimmed;
}

/** Plain VACUUM (ANALYZE): marks the space reusable and refreshes stats; does not return disk to the OS. Cannot run in a transaction. */
export async function vacuumAnalyze(db: DB, log: (m: string) => void = () => {}): Promise<void> {
  for (const t of ["enrichment_job_items", "enrichment_jobs", "spend_approvals"]) {
    try {
      await sql`vacuum (analyze) ${sql.table(t)}`.execute(db);
      log(`vacuum (analyze) ${t} done`);
    } catch (e) {
      log(`vacuum ${t} skipped: ${(e as Error).message.slice(0, 120)}`);
    }
  }
}
