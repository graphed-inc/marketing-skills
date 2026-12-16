import { Kysely, sql } from "kysely";

// HubSpot company lifecycle stage on every account: the TAM is a prospecting
// tool, so customers, open deals and the other off-limits stages are hidden by default.
// Written by the daily crm-daily job straight from the warehouse — not an observation-backed
// field, because refreshCurrent() would blank it (there are no observations for it).
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("accounts").addColumn("crm_lifecycle", "text").execute();
  await sql`create index accounts_crm_lifecycle_idx on accounts (crm_lifecycle) where crm_lifecycle is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists accounts_crm_lifecycle_idx`.execute(db);
  await db.schema.alterTable("accounts").dropColumn("crm_lifecycle").execute();
}
