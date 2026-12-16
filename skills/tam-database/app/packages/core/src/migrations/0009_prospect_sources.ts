import { Kysely, sql } from "kysely";

// More sources of new TAM accounts, all through the Factors ICP gate:
//   prospect_candidates   one row per domain found by a non-Factors source (hubspot, storeleads_new,
//                         funding) with the gate decision. Factors keeps its own factors_domains.
//   accounts.*            growth signals for young companies whose revenue/headcount data lags:
//                         funding stage/date/total, headcount growth, buying-team size (Apollo departments from clients/company.json buyer_departments).
//   provider_runs         account_id becomes nullable: a funding-feed name search runs before
//                         the company has a domain, let alone an account.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("prospect_candidates")
    .addColumn("domain", "text", (c) => c.primaryKey())
    .addColumn("source", "text", (c) => c.notNull()) //    hubspot | storeleads_new | funding
    .addColumn("source_ref", "jsonb", (c) => c.notNull().defaultTo(sql`'{}'::jsonb`)) // what the source said
    .addColumn("first_seen", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("account_id", "bigint", (c) => c.references("accounts.id"))
    .addColumn("gate_status", "text", (c) => c.notNull().defaultTo("pending")) // pending | candidate | approved | tam | rejected | noise
    .addColumn("gate_reason", "text")
    .addColumn("gate_segment", "text")
    .addColumn("gate_evidence", "jsonb")
    .addColumn("gate_checked_at", "timestamptz")
    .execute();
  await sql`create index prospect_candidates_pending_idx on prospect_candidates (source, first_seen) where gate_status = 'pending'`.execute(db);

  await db.schema
    .alterTable("accounts")
    .addColumn("latest_funding_stage", "text")
    .addColumn("latest_funding_date", "date")
    .addColumn("total_funding_usd", "numeric")
    .addColumn("headcount_growth_6m", "numeric")
    .addColumn("headcount_growth_12m", "numeric")
    .addColumn("buyer_team_size", "integer")
    .execute();
  await sql`create index accounts_latest_funding_date_idx on accounts (latest_funding_date) where latest_funding_date is not null`.execute(db);

  await sql`alter table provider_runs alter column account_id drop not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists accounts_latest_funding_date_idx`.execute(db);
  await db.schema
    .alterTable("accounts")
    .dropColumn("latest_funding_stage").dropColumn("latest_funding_date").dropColumn("total_funding_usd")
    .dropColumn("headcount_growth_6m").dropColumn("headcount_growth_12m").dropColumn("buyer_team_size")
    .execute();
  await db.schema.dropTable("prospect_candidates").ifExists().execute();
}
