import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type {
  GoogleAdsActionsTable,
  GoogleAdsMemoryTable,
  GoogleAdsRunsTable,
} from "../google-ads/tables";

// Shim for the google-ads kit's `getDb()`. The rest of the app talks to the
// same Postgres through src/db.js (plain pg); the kit's three tables are
// created by src/migrate.js alongside everything else.
export interface Database {
  google_ads_memory: GoogleAdsMemoryTable;
  google_ads_runs: GoogleAdsRunsTable;
  google_ads_actions: GoogleAdsActionsTable;
}

let db: Kysely<Database> | null = null;

export function getDb(): Kysely<Database> {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set (injected by Graphed in the cloud only).");
  }
  db ??= new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 }),
    }),
  });
  return db;
}

export async function destroyDb(): Promise<void> {
  if (!db) return;
  await db.destroy();
  db = null;
}
