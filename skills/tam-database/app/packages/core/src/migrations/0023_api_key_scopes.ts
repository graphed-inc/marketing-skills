import { Kysely, sql } from "kysely";

// Safer read-API keys.
//   api_keys          expires_at (null = never), last_used_at (written at most once a minute) and scopes
//                     (text[]: contacts = people and web events in API answers and exports,
//                     customers = filters that return current customers).
//   refresh_requests  api_key_id: which read-API key filed it, so open requests per key can be capped.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("api_keys")
    .addColumn("expires_at", "timestamptz")
    .addColumn("last_used_at", "timestamptz")
    .addColumn("scopes", sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'::text[]`))
    .execute();
  await db.schema.alterTable("refresh_requests").addColumn("api_key_id", "bigint").execute();
  await sql`create index refresh_requests_api_key_idx on refresh_requests (api_key_id, status) where api_key_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists refresh_requests_api_key_idx`.execute(db);
  await db.schema.alterTable("refresh_requests").dropColumn("api_key_id").execute();
  await db.schema.alterTable("api_keys").dropColumn("expires_at").dropColumn("last_used_at").dropColumn("scopes").execute();
}
