import { action } from "@graphed/cloud-sdk";
import { and, eq, inArray } from "drizzle-orm";
import { assertIdle } from "../storage.js";
import { concurrency, rowIds, sheetRef } from "../inputs.js";
import { rows } from "../tables.js";

export default action(
  { input: sheetRef.extend({ rowIds }), concurrency },
  async ({ sheetId, rowIds }, { db }) => {
    await assertIdle(db);
    const removed = await db
      .delete(rows)
      .where(and(eq(rows.sheetId, sheetId), inArray(rows.id, rowIds)))
      .returning({ id: rows.id });
    return { rowIds: removed.map(({ id }) => id) };
  },
);
