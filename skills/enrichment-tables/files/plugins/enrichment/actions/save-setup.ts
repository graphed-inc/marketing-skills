import { action } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { concurrency, key, type WriteContext } from "../inputs.js";
import { jsonObject } from "../model-shared.js";
import { nextSetupStep, setupStep } from "../setup-shared.js";
import {
  ensureSetup,
  getSheet,
  lock,
  readSetup,
  sheetColumns,
} from "../storage.js";
import { setup } from "../tables.js";

const input = z.object({
  step: setupStep,
  sheetId: key.optional(),
  columnIds: key.array().max(3).optional(),
  pending: jsonObject.nullable().optional(),
});
export default action(
  { input, concurrency },
  async (input, { db, settings }: WriteContext) => {
    await lock(db);
    await ensureSetup(db);
    const current = await readSetup(db, settings);
    if (
      input.step !== current.step &&
      input.step !== nextSetupStep(current.step)
    )
      throw new Error("Finish the current setup step first.");
    const sheetId = input.sheetId ?? current.sheetId;
    const columnIds = input.columnIds ?? current.columnIds;
    if (input.step !== "source") await getSheet(db, sheetId);
    if (input.step === "run" || input.step === "done") {
      const columns = await sheetColumns(db, sheetId);
      if (
        !columnIds.length ||
        columnIds.some((id) => !columns.some((column) => column.id === id))
      )
        throw new Error("Add the suggested columns first.");
    }
    await db
      .update(setup)
      .set({
        step: input.step,
        sheetId: sheetId || null,
        columnIds,
        pending: input.pending ?? null,
      })
      .where(eq(setup.id, "default"));
    return readSetup(db, settings);
  },
);
