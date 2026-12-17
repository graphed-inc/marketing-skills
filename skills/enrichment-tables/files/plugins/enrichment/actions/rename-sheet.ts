import { action } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import { concurrency, name, sheetRef } from "../inputs.js";
import { getSheet } from "../storage.js";
import { sheets } from "../tables.js";

export default action(
  { input: sheetRef.extend({ name }), concurrency },
  async ({ sheetId, name }, { db }) => {
    await getSheet(db, sheetId);
    await db.update(sheets).set({ name }).where(eq(sheets.id, sheetId));
    return { sheetId, name };
  },
);
