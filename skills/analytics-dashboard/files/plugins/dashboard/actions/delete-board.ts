import { action } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { id } from "../inputs.js";
import { lockBoards } from "../storage.js";
import { boards } from "../tables.js";

export default action(
  { input: z.object({ id }), confirm: true },
  ({ id }, { db }) =>
    db.transaction(async (tx) => {
      await lockBoards(tx);
      await tx.delete(boards).where(eq(boards.id, id));
      return { id };
    }),
);
