import "./setup";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { FileMigrationProvider, Kysely, Migrator, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";

describe("migration 0023 (API key scopes)", () => {
  it("adds key expiry, last use, scopes and the request's key; rolls back cleanly", async () => {
    const name = `tam_test_m0023_${process.pid}`;
    const admin = new Pool({ connectionString: ADMIN_URL });
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name}`);
    const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: ADMIN_URL.replace(/\/[^/]*$/, `/${name}`) }) }) });
    const migrator = new Migrator({ db, provider: new FileMigrationProvider({ fs, path, migrationFolder: path.resolve(import.meta.dirname, "../src/migrations") }) });
    const cols = async (table: string) =>
      (await sql<{ column_name: string }>`select column_name from information_schema.columns where table_name = ${table}`.execute(db)).rows.map((r) => r.column_name);
    try {
      const to22 = await migrator.migrateTo("0022_fresh_data_and_flags");
      if (to22.error) throw to22.error;
      await sql`insert into api_keys (name, role, key_prefix, key_hash, created_by) values ('old', 'reader', 'tam_x', 'h', 't')`.execute(db);

      const up = await migrator.migrateToLatest();
      if (up.error) throw up.error;
      for (const c of ["expires_at", "last_used_at", "scopes"]) assert.ok((await cols("api_keys")).includes(c), c);
      assert.ok((await cols("refresh_requests")).includes("api_key_id"));
      const k = (await sql<{ scopes: string[]; expires_at: Date | null }>`select scopes, expires_at from api_keys`.execute(db)).rows[0];
      assert.deepEqual(k, { scopes: [], expires_at: null }); // existing keys: no scopes, never expire
      const acc = await cols("accounts");
      assert.ok(acc.includes("sig_new_leader") && acc.includes("buyer_team_size"));

      const down = await migrator.migrateTo("0022_fresh_data_and_flags"); // undoes 0023 and anything newer
      if (down.error) throw down.error;
      assert.ok(!(await cols("api_keys")).includes("scopes"));
      assert.ok(!(await cols("refresh_requests")).includes("api_key_id"));
    } finally {
      await db.destroy();
      await admin.query(`drop database if exists ${name} with (force)`);
      await admin.end();
    }
  });
});
