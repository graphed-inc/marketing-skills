import { Kysely, sql } from "kysely";

// HubSpot "last contacted" and company owner on every account. Last contacted
// used to live only on factors_domains, so "Not contacted in" silently dropped every account that
// never visited the site. AEs carry a named book of accounts; everything else should sit with no owner
// or a non-AE owner, so the owner filter needs to know who is an AE (crm_owners.is_ae).
// Both are written by the crm-daily job alongside crm_lifecycle.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("accounts")
    .addColumn("crm_last_contacted", "timestamptz")
    .addColumn("crm_owner_id", "text")
    .execute();
  await sql`create index accounts_crm_owner_idx on accounts (crm_owner_id) where crm_owner_id is not null`.execute(db);
  await db.schema
    .createTable("crm_owners")
    .addColumn("owner_id", "text", (c) => c.primaryKey())
    .addColumn("name", "text")
    .addColumn("email", "text")
    .addColumn("active", "boolean", (c) => c.notNull().defaultTo(false))
    .addColumn("team_ids", sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn("is_ae", "boolean", (c) => c.notNull().defaultTo(false))
    .addColumn("updated_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("crm_owners").execute();
  await sql`drop index if exists accounts_crm_owner_idx`.execute(db);
  await db.schema.alterTable("accounts").dropColumn("crm_owner_id").dropColumn("crm_last_contacted").execute();
}
