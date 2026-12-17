import { action } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import { assertIdle } from "../storage.js";
import { concurrency, sheetRef } from "../inputs.js";
import { sheets } from "../tables.js";

export default action(
  { input: sheetRef, concurrency },
  async ({ sheetId }, { db }) => {
    await assertIdle(db);
    await db.delete(sheets).where(eq(sheets.id, sheetId));
    return { sheetId };
  },
);
