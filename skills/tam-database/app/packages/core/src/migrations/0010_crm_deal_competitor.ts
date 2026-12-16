import { Kysely, sql } from "kysely";

// What a prospect stayed on when we lost the deal (win-back play). HubSpot deal
// property competitor_used, rolled up per account by the crm-daily job (crm-deals.ts):
//   crm_lost_to             competitor slug (or manual / in_house / agency) on the account's latest closed-lost deal
//   crm_lost_at             when that deal entered closed-lost
//   crm_competitor_renewal  the rep-entered competitor contract renewal date, when any deal has one
// Software competitors also land as tech_<slug> observations, so competitor_tech fills from them.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("accounts")
    .addColumn("crm_lost_to", "text")
    .addColumn("crm_lost_at", "date")
    .addColumn("crm_competitor_renewal", "date")
    .execute();
  await sql`create index accounts_crm_lost_to_idx on accounts (crm_lost_to) where crm_lost_to is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists accounts_crm_lost_to_idx`.execute(db);
  await db.schema.alterTable("accounts").dropColumn("crm_lost_to").dropColumn("crm_lost_at").dropColumn("crm_competitor_renewal").execute();
}
