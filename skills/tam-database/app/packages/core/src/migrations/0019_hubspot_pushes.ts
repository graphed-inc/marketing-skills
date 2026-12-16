import { Kysely, sql } from "kysely";

// "Send to HubSpot" on the account page. One row per click: who sent it, which
// HubSpot owner they chose, and what happened (company found or created, contacts added, owner set or refused). It also stops a
// double-click from running twice, and the crm sync reads it so a just-created company keeps its new owner until the warehouse
// catches up.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("hubspot_pushes")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("account_id", "bigint", (c) => c.notNull().references("accounts.id"))
    .addColumn("owner_id", "text", (c) => c.notNull())
    .addColumn("requested_by", "text", (c) => c.notNull())
    .addColumn("status", "text", (c) => c.notNull()) // running | done | partial | blocked | failed
    .addColumn("company_id", "text")
    .addColumn("company_created", "boolean", (c) => c.notNull().defaultTo(false))
    .addColumn("owner_set", "boolean", (c) => c.notNull().defaultTo(false))
    .addColumn("contacts_created", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("contacts_updated", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("result", "jsonb")
    .addColumn("error", "text")
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("finished_at", "timestamptz")
    .execute();
  await sql`create index hubspot_pushes_account_idx on hubspot_pushes (account_id, created_at desc)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("hubspot_pushes").execute();
}
