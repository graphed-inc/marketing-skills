import { createHash } from "node:crypto";
import type { AppDatabase, QueryTools } from "@graphed/cloud-sdk";
import { and, desc, eq, notExists } from "drizzle-orm";
import { boardInput, type BoardConfig, type BoardSelection } from "./inputs.js";
import { freshness, lockProjection, needsProjection } from "./projections.js";
import { readWindow } from "./series.js";
import { findBoard } from "./storage.js";
import { boardSnapshots } from "./tables.js";
import { InvalidBoard, loadBoard } from "./warehouse.js";

const snapshotMaxAge = 60 * 60 * 1000;
const retainedSnapshots = 8;
type Context = { db: AppDatabase; tools: Pick<QueryTools, "warehouse"> };

export function boardFingerprint(config: BoardConfig) {
  return createHash("sha256")
    .update(JSON.stringify(boardInput.parse(config)))
    .digest("hex");
}

export function boardProjectionKey(boardKey: string) {
  return `dashboard.board_snapshots:${boardKey}`;
}

export async function readBoardSnapshot(
  input: BoardSelection,
  { db, tools }: Context,
  refresh?: { asOf?: string; newerThan?: string; existingFingerprint?: string },
) {
  const boardId = "id" in input ? input.id : null;
  const config =
    "config" in input ? input.config : (await findBoard(db, input.id))?.config;
  if (!config) return { status: "missing" as const };
  const window = readWindow(config.defaultRange, input.start, input.end);
  const boardKey = boardId ?? "";
  const fingerprint = boardFingerprint(config);
  const existingFingerprint = refresh?.existingFingerprint;
  if (existingFingerprint && existingFingerprint !== fingerprint)
    return { status: "missing" as const };
  const scope = eq(boardSnapshots.boardKey, boardKey);
  const key = and(
    scope,
    eq(boardSnapshots.fingerprint, fingerprint),
    eq(boardSnapshots.start, window.start),
    eq(boardSnapshots.end, window.end),
  );
  const read = async () => {
    const [row] = await db.select().from(boardSnapshots).where(key).limit(1);
    return row;
  };
  const result = (row: typeof boardSnapshots.$inferSelect) => ({
    ...row.data,
    ...freshness(row.asOf, snapshotMaxAge),
  });

  let row = await read();
  if (row && !needsProjection(row, refresh)) return result(row);
  await lockProjection(db, boardProjectionKey(boardKey));
  row = await read();
  if (!row && existingFingerprint) return { status: "missing" as const };
  if (row && !needsProjection(row, refresh)) return result(row);

  const asOf = new Date().toISOString();
  const data = await loadBoard(tools.warehouse, config, window).catch(
    (error) => {
      if (error instanceof InvalidBoard)
        return { config, ...window, status: "invalid" as const };
      if (refresh) throw error;
      return { config, ...window, status: "unavailable" as const };
    },
  );
  if (data.status === "unavailable") return data;

  await db
    .insert(boardSnapshots)
    .values({ boardKey, boardId, fingerprint, ...window, data, asOf })
    .onConflictDoUpdate({
      target: [
        boardSnapshots.boardKey,
        boardSnapshots.fingerprint,
        boardSnapshots.start,
        boardSnapshots.end,
      ],
      set: { data, asOf },
    });

  const retained = db
    .select({
      fingerprint: boardSnapshots.fingerprint,
      start: boardSnapshots.start,
      end: boardSnapshots.end,
    })
    .from(boardSnapshots)
    .where(scope)
    .orderBy(
      desc(boardSnapshots.asOf),
      desc(boardSnapshots.end),
      desc(boardSnapshots.start),
      boardSnapshots.fingerprint,
    )
    .limit(retainedSnapshots)
    .as("retained");
  await db.delete(boardSnapshots).where(
    and(
      scope,
      notExists(
        db
          .select()
          .from(retained)
          .where(
            and(
              eq(retained.fingerprint, boardSnapshots.fingerprint),
              eq(retained.start, boardSnapshots.start),
              eq(retained.end, boardSnapshots.end),
            ),
          ),
      ),
    ),
  );
  return { ...data, ...freshness(asOf, snapshotMaxAge) };
}
