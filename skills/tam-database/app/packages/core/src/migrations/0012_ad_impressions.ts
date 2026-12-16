import { Kysely, sql } from "kysely";

// Ad reach per account, for plays like "best-fit accounts that have never been on our site or seen an
// impression" (optional, from Factors). Factors' saved report "LinkedIn ads impressions by account" gives LinkedIn company-level
// impressions by domain; Meta and Google don't report impressions by company, so LinkedIn is the only network.
//
//   ad_impressions        one row per network × domain × pulled window (a day from the daily routine, a
//                         3-day chunk from the backfill). Windows never overlap, so sums are exact.
//   ad_impression_files   which storage files were ingested (Graphed storage has no listing; keys are probed)
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("ad_impressions")
    .addColumn("network", "text", (c) => c.notNull()) //       linkedin
    .addColumn("domain", "text", (c) => c.notNull()) //        normalized (normalizeDomain)
    .addColumn("day_from", "date", (c) => c.notNull())
    .addColumn("day_to", "date", (c) => c.notNull())
    .addColumn("company_name", "text")
    .addColumn("impressions", "integer", (c) => c.notNull())
    .addColumn("account_id", "bigint", (c) => c.references("accounts.id"))
    .addColumn("storage_key", "text")
    .addColumn("ingested_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint("ad_impressions_pk", ["network", "domain", "day_from"])
    .execute();
  await sql`create index ad_impressions_account_idx on ad_impressions (account_id, day_to) where impressions > 0`.execute(db);

  await db.schema
    .createTable("ad_impression_files")
    .addColumn("storage_key", "text", (c) => c.primaryKey())
    .addColumn("network", "text", (c) => c.notNull())
    .addColumn("day_from", "date", (c) => c.notNull())
    .addColumn("day_to", "date", (c) => c.notNull())
    .addColumn("rows", "integer", (c) => c.notNull())
    .addColumn("domains_seen", "integer", (c) => c.notNull()) // domains with impressions > 0
    .addColumn("impressions", "integer", (c) => c.notNull())
    .addColumn("ingested_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("ad_impression_files").execute();
  await db.schema.dropTable("ad_impressions").execute();
}
