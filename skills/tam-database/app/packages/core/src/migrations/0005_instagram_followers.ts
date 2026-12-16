import { Kysely, sql } from "kysely";

// Instagram follower count: shown on the account page rounded to the
// nearest thousand; backfilled for the top 25% of e-commerce accounts by revenue.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("accounts").addColumn("instagram_followers", "bigint").execute();
  await sql`create index accounts_ecom_revenue_idx on accounts (revenue_annual_usd desc) where tam_segment = 'ecommerce'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists accounts_ecom_revenue_idx`.execute(db);
  await db.schema.alterTable("accounts").dropColumn("instagram_followers").execute();
}
