import { action } from "@graphed/cloud-sdk";
import { and, eq } from "drizzle-orm";
import { concurrency, setAuto, type WriteContext } from "../inputs.js";
import { authorize } from "../quote.js";
import { prepareQuote } from "../quotes-storage.js";
import { assertIdle } from "../storage.js";
import { columns } from "../tables.js";

export default action(
  { input: setAuto, concurrency },
  async (
    { sheetId, columnId, enabled, token, confirmed },
    { db, settings }: WriteContext,
  ) => {
    await assertIdle(db);
    if (enabled) {
      if (!token || !confirmed)
        throw new Error("Review the per-row cost and confirm auto-update.");
      const quote = await prepareQuote(db, settings, {
        kind: "auto",
        sheetId,
        columnId,
      });
      authorize(quote.secret, quote.request, token, confirmed);
    }
    const [column] = await db
      .update(columns)
      .set({ autoUpdate: enabled })
      .where(and(eq(columns.sheetId, sheetId), eq(columns.id, columnId)))
      .returning();
    if (!column) throw new Error("Column not found.");
    return column;
  },
);
