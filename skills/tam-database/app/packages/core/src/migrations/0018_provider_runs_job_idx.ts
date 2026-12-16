import { Kysely, sql } from "kysely";

// provider_runs.first_job_id had no index (2026-11-16). Every check "does this job own a run?" and every foreign-key check
// on deleting a job scanned all of provider_runs: the junk-job prune spent 3+ minutes per 1,000 jobs on it. Small table,
// built in well under a second.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create index if not exists provider_runs_first_job_idx on provider_runs (first_job_id) where first_job_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists provider_runs_first_job_idx`.execute(db);
}
