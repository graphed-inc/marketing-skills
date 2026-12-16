import { Kysely, sql } from "kysely";

// Ad audiences kept in sync with Primer (optional): an ad play's live account list is sent to a Primer audience
// once a day, for Meta and paid social ads.
//
//   ad_audience_syncs    one row per play we push: Primer dataset names, the Primer audience it feeds, on/off,
//                        who approved it and their words, and the latest Primer status snapshot (for the Plays page)
//   ad_audience_members  every domain ever sent, with when it joined and when it left the list. Primer's ingest
//                        API can't delete, so a domain that leaves is pushed to the "exits" dataset, which the
//                        audience excludes.
//   ad_audience_runs     one row per daily run: list size, joins, exits, what Primer accepted, errors
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("ad_audience_syncs")
    .addColumn("slug", "text", (c) => c.primaryKey()) //               the play slug (plays.ts AD_PLAYS)
    .addColumn("primer_audience_name", "text", (c) => c.notNull()) // as named in Primer
    .addColumn("primer_audience_id", "text") //                       found by name on the first status check
    .addColumn("primer_dataset", "text", (c) => c.notNull()) //       accounts in the list (audience: is within)
    .addColumn("primer_exit_dataset", "text", (c) => c.notNull()) //  accounts that left (audience: exclude)
    .addColumn("enabled", "boolean", (c) => c.notNull().defaultTo(true))
    .addColumn("approved_by", "text", (c) => c.notNull())
    .addColumn("approval", "text", (c) => c.notNull()) //             verbatim
    .addColumn("primer_status", "jsonb") //                           latest audience + dataset snapshot
    .addColumn("primer_status_at", "timestamptz")
    .addColumn("primer_status_error", "text")
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("updated_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  await db.schema
    .createTable("ad_audience_members")
    .addColumn("sync_slug", "text", (c) => c.notNull().references("ad_audience_syncs.slug"))
    .addColumn("domain", "text", (c) => c.notNull())
    .addColumn("account_id", "bigint", (c) => c.references("accounts.id"))
    .addColumn("first_added_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("last_in_list_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("exited_at", "timestamptz") //                         null = in the list now
    .addColumn("exit_reason", "text")
    .addPrimaryKeyConstraint("ad_audience_members_pk", ["sync_slug", "domain"])
    .execute();

  await db.schema
    .createTable("ad_audience_runs")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("sync_slug", "text", (c) => c.notNull().references("ad_audience_syncs.slug"))
    .addColumn("started_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("finished_at", "timestamptz")
    .addColumn("status", "text", (c) => c.notNull()) //              ok | dry_run | no_key | refused | error
    .addColumn("list_size", "integer")
    .addColumn("joined", "integer")
    .addColumn("exited", "integer")
    .addColumn("returned", "integer")
    .addColumn("accepted", "integer") //                              records Primer accepted (both datasets)
    .addColumn("error", "text")
    .addColumn("detail", "jsonb")
    .execute();
  await sql`create index ad_audience_runs_slug_idx on ad_audience_runs (sync_slug, started_at desc)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("ad_audience_runs").execute();
  await db.schema.dropTable("ad_audience_members").execute();
  await db.schema.dropTable("ad_audience_syncs").execute();
}
