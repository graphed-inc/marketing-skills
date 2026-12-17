import { action } from "@graphed/cloud-sdk";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { id } from "../inputs.js";
import { listBoards, lockBoards, maxBoards } from "../storage.js";
import { boards } from "../tables.js";

export default action(
  { input: z.object({ ids: z.array(id).max(maxBoards) }) },
  ({ ids }, { db }) =>
    db.transaction(async (tx) => {
      await lockBoards(tx);
      const existing = new Set((await listBoards(tx)).map(({ id }) => id));
      if (
        ids.length !== existing.size ||
        new Set(ids).size !== existing.size ||
        !ids.every((id) => existing.has(id))
      )
        throw new Error("The board list changed. Reload before reordering.");
      for (const [position, id] of ids.entries()) {
        await tx
          .update(boards)
          .set({ position, updatedAt: sql`now()` })
          .where(eq(boards.id, id));
      }
      return { ids };
    }),
);
