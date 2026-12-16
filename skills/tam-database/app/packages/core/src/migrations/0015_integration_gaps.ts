import { Kysely, sql } from "kysely";

// "We built what they asked for": accounts lost because an integration was missing.
// When product ships one, that list should be ready instantly, and product should see demand per integration.
//
//   integration_gaps     slugs (integrations.ts) of the integrations they asked for, from the HubSpot deal field
//                        "What kind of integration is missing?" and the lost-reason read; synced daily, no model
//   integration_gap_at   date of the newest deal or loss that named one
//
// The registry of shipped integrations lives in app_settings key integrations_shipped
// (JSON text: [{ slug, shipped_at, note }]); no table needed.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table accounts add column integration_gaps text[] not null default '{}'`.execute(db);
  await sql`alter table accounts add column integration_gap_at timestamptz`.execute(db);
  await sql`create index accounts_integration_gaps_idx on accounts using gin (integration_gaps)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists accounts_integration_gaps_idx`.execute(db);
  await sql`alter table accounts drop column if exists integration_gap_at`.execute(db);
  await sql`alter table accounts drop column if exists integration_gaps`.execute(db);
}
