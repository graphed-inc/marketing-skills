import type { AppDatabase, AppSql } from "@graphed/cloud-sdk";
import { sql } from "drizzle-orm";

export function freshness(timestamp: string, maxAge: number) {
  const asOf = new Date(timestamp).toISOString();
  return { asOf, stale: Date.now() - Date.parse(asOf) >= maxAge };
}

// Plugin handlers and steps run in an App DB transaction. A second reader
// rechecks the projection after the first writer has committed.
export function lockProjection(db: AppDatabase, key: string) {
  return db.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
  );
}

export async function tryLockProjection(sql: AppSql, key: string) {
  const [row] = await sql<{ acquired: boolean }>`
    SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS acquired
  `;
  return row?.acquired === true;
}

export function needsProjection(
  row: { asOf: string } | undefined,
  refresh?: { asOf?: string; newerThan?: string },
) {
  if (!row) return true;
  if (!refresh) return false;
  if (refresh.newerThan)
    return Date.parse(row.asOf) < Date.parse(refresh.newerThan);
  return !refresh.asOf || new Date(row.asOf).toISOString() === refresh.asOf;
}
