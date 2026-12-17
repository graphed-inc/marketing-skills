import { withStepContext } from "@graphed/cloud-sdk";
import { eq, sql } from "drizzle-orm";
import { FatalError, getWorkflowMetadata } from "workflow";
import { start } from "workflow/api";
import type { BoardConfig } from "../inputs.js";
import { boardResult, findBoard, lockBoards, maxBoards } from "../storage.js";
import { boards } from "../tables.js";
import { InvalidBoard, verifyBoard } from "../warehouse.js";
import { refreshBoard } from "./refresh.js";

type SaveBoard = { id?: string; config: BoardConfig };

export async function saveBoard(input: SaveBoard) {
  "use workflow";
  const saved = await persistBoard(input, getWorkflowMetadata().workflowRunId);
  await enqueueBoardRefresh(saved.id, saved.updatedAt);
  return saved;
}

async function enqueueBoardRefresh(id: string, savedAt: string) {
  "use step";
  await start(refreshBoard, [{ selection: { id }, savedAt }]);
}

export async function persistBoard({ id, config }: SaveBoard, newId: string) {
  "use step";
  return withStepContext(async ({ db, tools }) => {
    if (!id) {
      const existing = await findBoard(db, newId);
      if (existing) return existing;
    }
    await verifyBoard(tools.warehouse, config).catch((error) => {
      if (error instanceof InvalidBoard) throw new FatalError(error.message);
      throw error;
    });
    const values = { ...config, groupBy: config.groupBy ?? null };
    await lockBoards(db);
    if (!id) {
      const existing = await findBoard(db, newId);
      if (existing) return existing;
    }
    if (id) {
      const [saved] = await db
        .update(boards)
        .set({ ...values, updatedAt: sql`now()` })
        .where(eq(boards.id, id))
        .returning();
      if (!saved) throw new FatalError("This board has been deleted.");
      return boardResult(saved);
    }
    const [position] = await db
      .select({
        next: sql<number>`coalesce(max(${boards.position}) + 1, 0)`,
        count: sql<number>`count(*)::int`,
      })
      .from(boards);
    if (position && position.count >= maxBoards)
      throw new FatalError("Delete a board before creating another.");
    const [saved] = await db
      .insert(boards)
      .values({ id: newId, ...values, position: position?.next ?? 0 })
      .returning();
    if (!saved) throw new Error("This board could not be saved.");
    return boardResult(saved);
  });
}
