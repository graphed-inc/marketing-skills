import { action, type ActionContext } from "@graphed/cloud-sdk";
import { eq, getTableColumns } from "drizzle-orm";
import { z } from "zod";
import {
  boardFingerprint,
  boardProjectionKey,
  readBoardSnapshot,
} from "../board-snapshots.js";
import type { SourceTarget } from "../inputs.js";
import { needsProjection, tryLockProjection } from "../projections.js";
import {
  boardRefreshKey,
  refreshInline,
  sourceRefreshKey,
} from "../refresh-claims.js";
import {
  readStoredSources,
  refreshCatalog,
  sourceProjectionKey,
} from "../source-catalog.js";
import { boardResult } from "../storage.js";
import {
  boardSnapshots,
  boards,
  sourceColumns,
  warehouseSyncEvents,
} from "../tables.js";

// The newer cloud-build reads the warehouse sync subscription.
export const options = {
  on: { warehouseSync: ["*"] },
  input: z.object({
    event: z.literal("warehouseSync"),
    sourceId: z.string(),
    sourceType: z.string(),
    syncedAt: z.string(),
    // Newer platforms name the schema and tables the load wrote.
    schema: z.string().optional(),
    tables: z.array(z.string()).optional(),
  }),
};

const boardLimit = 20;

// Older platforms send no schema. Source IDs live in the platform source
// registry, so fall back to shared schema names and per-source prefixes.
const schemaAliases = new Map([
  ["google_analytics_4", ["ga4"]],
  ["google_search_console", ["search", "gsc"]],
  ["google_sheets", ["gsheet"]],
  ["meta_ads", ["fb_ads"]],
]);

function matchesSourceType(sourceType: string) {
  if (!/^[a-z][a-z0-9_]*$/.test(sourceType)) return () => false;
  const prefixes = [sourceType, ...(schemaAliases.get(sourceType) ?? [])];
  return (schema: string) =>
    prefixes.some(
      (prefix) => schema === prefix || schema.startsWith(`${prefix}_`),
    );
}

function findSavedSnapshots(db: ActionContext["db"]) {
  return db
    .select({
      fingerprint: boardSnapshots.fingerprint,
      start: boardSnapshots.start,
      end: boardSnapshots.end,
      asOf: boardSnapshots.asOf,
      board: getTableColumns(boards),
    })
    .from(boardSnapshots)
    .innerJoin(boards, eq(boardSnapshots.boardId, boards.id));
}

export default action(
  options,
  async ({ sourceId, sourceType, syncedAt, schema }, context) => {
    const { db, sql } = context;
    const summary = { refreshedBoards: 0, skipped: 0, catalog: 0 };
    const completion = z.iso.datetime({ offset: true }).safeParse(syncedAt);
    if (!completion.success || !sourceId) return summary;
    const eventKey = JSON.stringify([
      "dashboard.warehouse_sync",
      sourceId,
      syncedAt,
    ]);
    if (!(await tryLockProjection(sql, eventKey))) return summary;
    const [receipt] = await db
      .insert(warehouseSyncEvents)
      .values({ sourceId, syncedAt })
      .onConflictDoNothing()
      .returning({ sourceId: warehouseSyncEvents.sourceId });
    if (!receipt) return summary;

    const refresh = { newerThan: syncedAt };
    // Every table in the loaded schema may feed a view, so match on schema alone.
    const matches = schema
      ? (candidate: string) => candidate === schema
      : matchesSourceType(sourceType);
    const snapshots = (await findSavedSnapshots(db)).filter(({ board }) =>
      matches(board.schema),
    );
    const storedSources = await readStoredSources(db);
    const columns = (
      await db
        .select({
          schema: sourceColumns.schema,
          table: sourceColumns.table,
          asOf: sourceColumns.asOf,
        })
        .from(sourceColumns)
    ).filter(({ schema }) => matches(schema));

    const targets: SourceTarget[] = columns
      .filter((row) => needsProjection(row, refresh))
      .map(({ schema, table }) => ({ kind: "columns", schema, table }));
    if (
      storedSources &&
      needsProjection(storedSources, refresh) &&
      (snapshots.length ||
        columns.length ||
        storedSources.sources?.some(({ schema }) => matches(schema)))
    ) {
      targets.unshift({ kind: "sources" });
    }
    for (const target of targets) {
      await refreshInline(
        context,
        sourceRefreshKey(target),
        undefined,
        async () => {
          if (await tryLockProjection(sql, sourceProjectionKey(target))) {
            await refreshCatalog(target, context, refresh);
            summary.catalog++;
          }
        },
      );
    }

    const candidates = new Map<
      string,
      { lastUpdated: number; windows: typeof snapshots }
    >();
    for (const snapshot of snapshots) {
      const { board, asOf } = snapshot;
      if (snapshot.fingerprint !== boardFingerprint(boardResult(board).config))
        continue;
      const candidate = candidates.get(board.id) ?? {
        lastUpdated: Date.parse(board.updatedAt),
        windows: [],
      };
      candidate.lastUpdated = Math.max(candidate.lastUpdated, Date.parse(asOf));
      if (needsProjection(snapshot, refresh)) candidate.windows.push(snapshot);
      candidates.set(board.id, candidate);
    }
    const ordered = Array.from(candidates.entries())
      .filter(([, { windows }]) => windows.length)
      .sort(
        ([a, first], [b, second]) =>
          second.lastUpdated - first.lastUpdated || a.localeCompare(b),
      );
    summary.skipped = Math.max(0, ordered.length - boardLimit);

    for (const [id, { windows }] of ordered.slice(0, boardLimit)) {
      let refreshed = false;
      for (const snapshot of windows) {
        const selection = { id, start: snapshot.start, end: snapshot.end };
        const claim = await boardRefreshKey(db, selection);
        if (!claim) break;
        await refreshInline(context, claim.key, snapshot.asOf, async () => {
          if (!(await tryLockProjection(sql, boardProjectionKey(id)))) return;
          const result = await readBoardSnapshot(claim.selection, context, {
            ...refresh,
            existingFingerprint: snapshot.fingerprint,
          });
          refreshed ||= "asOf" in result;
        });
      }
      if (refreshed) summary.refreshedBoards++;
      else summary.skipped++;
    }
    return summary;
  },
);
