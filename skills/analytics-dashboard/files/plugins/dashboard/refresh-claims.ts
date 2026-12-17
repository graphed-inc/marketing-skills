import { randomUUID } from "node:crypto";
import type { AppDatabase, AppSql } from "@graphed/cloud-sdk";
import { and, eq, sql } from "drizzle-orm";
import { boardFingerprint } from "./board-snapshots.js";
import { refreshLeaseMs, type BoardSelection, type SourceTarget } from "./inputs.js";
import { readWindow } from "./series.js";
import { findBoard } from "./storage.js";
import { refreshClaims } from "./tables.js";

export type RefreshDatabase = { db: AppDatabase; sql: AppSql };

export async function boardRefreshKey(
  db: AppDatabase,
  selection: BoardSelection,
  savedAt?: string,
) {
  const config = "id" in selection
    ? (await findBoard(db, selection.id))?.config
    : selection.config;
  if (!config) return;
  // A delayed save refresh should use the current default window.
  const window = readWindow(
    config.defaultRange,
    savedAt ? undefined : selection.start,
    savedAt ? undefined : selection.end,
  );
  const subject = "id" in selection
    ? ["saved", selection.id]
    : ["draft", boardFingerprint(config)];
  return {
    key: JSON.stringify(["board", ...subject, window.start, window.end]),
    selection: { ...selection, ...window },
  };
}

export function sourceRefreshKey(target: SourceTarget) {
  return JSON.stringify([
    "catalog",
    target.kind,
    ...("schema" in target ? [target.schema] : []),
    ...("table" in target ? [target.table] : []),
  ]);
}

export async function refreshInline(
  database: RefreshDatabase,
  key: string,
  asOf: string | undefined,
  materialize: () => Promise<void>,
) {
  const runId = randomUUID();
  if (await claimRefresh(database, key, runId) !== runId)
    return { inFlight: true as const, asOf };
  try {
    await materialize();
    return { refreshed: true as const };
  } finally {
    await releaseRefresh(database.db, key, runId);
  }
}

export async function claimRefresh(
  { db, sql: execute }: RefreshDatabase,
  key: string,
  runId: string,
) {
  // An inline action holds its App DB transaction through materialization.
  // Probe the lock first so a contender never waits on its uncommitted upsert.
  const [guard] = await execute<{ acquired: boolean }>`
    SELECT pg_try_advisory_xact_lock(hashtextextended(${`dashboard.refresh:${key}`}, 0)) AS acquired
  `;
  if (!guard?.acquired) return null;

  // The persisted lease also covers the gap between workflow steps.
  const [claim] = await db
    .insert(refreshClaims)
    .values({ key, runId })
    .onConflictDoUpdate({
      target: refreshClaims.key,
      set: { runId, startedAt: sql`now()` },
      setWhere: sql`${refreshClaims.startedAt} < now() - (${refreshLeaseMs} * interval '1 millisecond')`,
    })
    .returning({ runId: refreshClaims.runId });
  if (claim) return claim.runId;

  // The upsert holds the conflicting row lock until the transaction commits.
  const [active] = await db
    .select({ runId: refreshClaims.runId })
    .from(refreshClaims)
    .where(eq(refreshClaims.key, key));
  if (!active) throw new Error("The dashboard refresh claim disappeared.");
  return active.runId;
}

export async function releaseRefresh(db: AppDatabase, key: string, runId: string) {
  await db
    .delete(refreshClaims)
    .where(and(eq(refreshClaims.key, key), eq(refreshClaims.runId, runId)));
}
