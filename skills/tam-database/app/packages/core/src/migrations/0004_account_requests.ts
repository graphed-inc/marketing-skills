import { Kysely, sql } from "kysely";

// Self-serve account enrichment: a teammate types what they want
// on an account page, the request is planned, run within a per-request cap, and the
// results are written back. refresh_requests becomes that request log; accounts gets
// an Instagram column for the account links panel.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("accounts").addColumn("instagram_url", "text").execute();
  await db.schema
    .alterTable("refresh_requests")
    .addColumn("request_text", "text")
    .addColumn("plan", "jsonb")
    .addColumn("result", "jsonb")
    .addColumn("est_usd", "numeric")
    .addColumn("cost_usd", "numeric")
    .addColumn("started_at", "timestamptz")
    .addColumn("finished_at", "timestamptz")
    .addColumn("error", "text")
    .execute();
  await sql`create index refresh_requests_status_idx on refresh_requests (status) where status in ('queued', 'running')`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists refresh_requests_status_idx`.execute(db);
  await db.schema
    .alterTable("refresh_requests")
    .dropColumn("request_text").dropColumn("plan").dropColumn("result").dropColumn("est_usd")
    .dropColumn("cost_usd").dropColumn("started_at").dropColumn("finished_at").dropColumn("error")
    .execute();
  await db.schema.alterTable("accounts").dropColumn("instagram_url").execute();
}
