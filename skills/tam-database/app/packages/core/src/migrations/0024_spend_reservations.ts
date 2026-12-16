import { Kysely, sql } from "kysely";

// Money held for a paid model call that runs outside provider_runs (call-intel note reads, the request planner).
// A row is written before the call, under the same advisory lock as provider-run reservations, and counts against
// the daily / monthly spend limits at its max_usd until it is deleted once the real cost is saved. A row left by a
// crashed run stops counting after 6 hours.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("spend_reservations")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("purpose", "text", (c) => c.notNull())
    .addColumn("max_usd", sql`numeric(12, 4)`, (c) => c.notNull())
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex("spend_reservations_created_idx").on("spend_reservations").column("created_at").execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("spend_reservations").execute();
}
