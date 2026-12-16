import { sql } from "kysely";
import { z } from "zod";
import { envSlice } from "../config";
import { syncFieldDefinitions } from "../tam/dictionary";
import { destroyDb, getDb, TEAM_ROLE } from "./index";

// Release step after migrations: syncs the data dictionary and (re)creates the
// least-privilege team role. Idempotent. If the managed database refuses
// CREATE ROLE, the app falls back to owner credentials with READ ONLY sessions
// and the admin page says so.
const env = z.object({ TEAM_DB_PASSWORD: z.string().min(16).optional() });

const TEAM_INSERT_TABLES = ["segments", "segment_versions", "exports", "refresh_requests"];

async function main(): Promise<void> {
  const db = getDb();
  const n = await syncFieldDefinitions(db);
  console.log(`field_definitions synced (${n} fields)`);

  const { TEAM_DB_PASSWORD } = envSlice(env);
  if (!TEAM_DB_PASSWORD) {
    console.log("TEAM_DB_PASSWORD not set — team routes use owner credentials in READ ONLY sessions.");
    await destroyDb();
    return;
  }
  try {
    const exists = await sql<{ n: number }>`select count(*)::int as n from pg_roles where rolname = ${TEAM_ROLE}`.execute(db);
    const pw = sql.lit(TEAM_DB_PASSWORD.replace(/'/g, "''"));
    if (exists.rows[0].n === 0) await sql`create role ${sql.id(TEAM_ROLE)} login password ${pw}`.execute(db);
    else await sql`alter role ${sql.id(TEAM_ROLE)} login password ${pw}`.execute(db);
    const dbName = (await sql<{ d: string }>`select current_database() as d`.execute(db)).rows[0].d;
    await sql`grant connect on database ${sql.id(dbName)} to ${sql.id(TEAM_ROLE)}`.execute(db);
    await sql`grant usage on schema public to ${sql.id(TEAM_ROLE)}`.execute(db);
    await sql`revoke all on all tables in schema public from ${sql.id(TEAM_ROLE)}`.execute(db);
    await sql`grant select on all tables in schema public to ${sql.id(TEAM_ROLE)}`.execute(db);
    await sql`revoke select on api_keys from ${sql.id(TEAM_ROLE)}`.execute(db);
    for (const t of TEAM_INSERT_TABLES) {
      await sql`grant insert on ${sql.id(t)} to ${sql.id(TEAM_ROLE)}`.execute(db);
    }
    await sql`grant update (version, filters, name, description, updated_at) on segments to ${sql.id(TEAM_ROLE)}`.execute(db);
    await sql`grant usage, select on all sequences in schema public to ${sql.id(TEAM_ROLE)}`.execute(db);
    await sql`alter role ${sql.id(TEAM_ROLE)} set default_transaction_read_only = on`.execute(db);
    console.log(`role ${TEAM_ROLE}: SELECT on all tables except api_keys; INSERT only on ${TEAM_INSERT_TABLES.join(", ")}.`);
  } catch (error) {
    console.error(`Could not create/alter role ${TEAM_ROLE} (managed DB may not allow CREATE ROLE):`, error instanceof Error ? error.message : error);
    console.error("Unset TEAM_DB_PASSWORD to use the READ ONLY owner-session fallback, or ask Graphed for a reader role.");
    process.exitCode = 1;
  }
  await destroyDb();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
