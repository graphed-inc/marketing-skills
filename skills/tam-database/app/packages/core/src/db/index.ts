import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import { Pool } from "pg";
import { z } from "zod";
import { coreEnv, envSlice } from "../config";
import type { Database } from "./types";

// Two pools per process:
//   getDb()      owner credentials — imports, enrichment, admin. Never used by team routes.
//   getTeamDb()  team reads. Connects as the least-privilege `tam_team` role when
//                TEAM_DB_PASSWORD is set (SELECT on everything, INSERT only on
//                segments/segment_versions/exports/refresh_requests — see db/roles.ts),
//                and every session defaults to READ ONLY with a statement timeout.
// The globalThis stash survives Next.js dev hot-reloads.
const globalForDb = globalThis as unknown as { __appDb?: Kysely<Database>; __teamDb?: Kysely<Database> };

const teamEnv = z.object({
  TEAM_DB_PASSWORD: z.string().min(16).optional(),
  TEAM_QUERY_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
});

export function getDb(): Kysely<Database> {
  if (!globalForDb.__appDb) {
    globalForDb.__appDb = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new Pool({ connectionString: coreEnv().DATABASE_URL }),
      }),
    });
  }
  return globalForDb.__appDb;
}

export const TEAM_ROLE = "tam_team";

/** Owner DATABASE_URL with the user/password swapped for the team role. */
export function teamConnectionString(): { url: string; mode: "team_role" | "owner_read_only" } {
  const { TEAM_DB_PASSWORD } = envSlice(teamEnv);
  const owner = new URL(coreEnv().DATABASE_URL);
  if (!TEAM_DB_PASSWORD) return { url: owner.toString(), mode: "owner_read_only" };
  owner.username = TEAM_ROLE;
  owner.password = TEAM_DB_PASSWORD;
  return { url: owner.toString(), mode: "team_role" };
}

export function teamAccessMode(): "team_role" | "owner_read_only" {
  return teamConnectionString().mode;
}

export function getTeamDb(): Kysely<Database> {
  if (!globalForDb.__teamDb) {
    const { TEAM_QUERY_TIMEOUT_MS } = envSlice(teamEnv);
    globalForDb.__teamDb = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: teamConnectionString().url,
          max: 10, // the Plays page fans out ~50 queries; keep this small, the managed Postgres server is shared
          options: `-c default_transaction_read_only=on -c statement_timeout=${TEAM_QUERY_TIMEOUT_MS}`,
        }),
      }),
    });
  }
  return globalForDb.__teamDb;
}

/**
 * The only team write path: saved segments, export snapshots and refresh requests.
 * Opens a READ WRITE transaction on the team pool; with the tam_team role the
 * database itself refuses anything beyond INSERT/UPDATE on those tables.
 */
export async function teamWrite<T>(fn: (trx: Transaction<Database>) => Promise<T>): Promise<T> {
  return getTeamDb()
    .transaction()
    .execute(async (trx) => {
      await sql`set transaction read write`.execute(trx);
      return fn(trx);
    });
}

/** Job entrypoints must call this before exiting, or the pools keep the process alive. */
export async function destroyDb(): Promise<void> {
  for (const key of ["__appDb", "__teamDb"] as const) {
    const db = globalForDb[key];
    if (db) {
      await db.destroy();
      globalForDb[key] = undefined;
    }
  }
}
