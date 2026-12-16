import { Kysely, sql } from "kysely";

// "Send to HubSpot" was removed soon after it shipped: AEs email a contact instead, and the Gmail
// extension creates the HubSpot records. The table never held a row.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("hubspot_pushes").ifExists().execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`select 1`.execute(db); // 0019 recreates it if rolled back that far
}
