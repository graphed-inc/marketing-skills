import type { AppDatabase } from "@graphed/cloud-sdk";
import { eq, sql } from "drizzle-orm";
import { initialSetup, setupState } from "./setup.js";
import { boards, setup } from "./tables.js";

export const maxBoards = 1000;

export function boardResult(row: typeof boards.$inferSelect) {
  const { id, createdAt, updatedAt, position, groupBy, ...config } = row;
  return {
    id,
    createdAt,
    updatedAt,
    position,
    config: { ...config, ...(groupBy === null ? {} : { groupBy }) },
  };
}

export async function listBoards(db: AppDatabase) {
  const rows = await db
    .select()
    .from(boards)
    .orderBy(boards.position, boards.createdAt, boards.id)
    .limit(maxBoards);
  return rows.map(boardResult);
}

export async function findBoard(db: AppDatabase, id: string) {
  const [row] = await db
    .select()
    .from(boards)
    .where(eq(boards.id, id))
    .limit(1);
  return row ? boardResult(row) : null;
}

export async function readSetup(db: AppDatabase, defaultRange: number) {
  const [row] = await db
    .select()
    .from(setup)
    .where(eq(setup.id, "workspace"))
    .limit(1);
  return row ? setupState.parse(row.state) : initialSetup(defaultRange);
}

export function lockBoards(db: AppDatabase) {
  return db.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('dashboard.boards'))`,
  );
}
