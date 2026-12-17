import { randomUUID } from "node:crypto";
import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { concurrency, key, name } from "../inputs.js";
import { sheetKind } from "../model-shared.js";
import { ensureSetup, getSheet, lock } from "../storage.js";
import { sheets } from "../tables.js";

export default action(
  {
    input: z.object({ id: key.optional(), name, kind: sheetKind }),
    concurrency,
  },
  async (input, { db }) => {
    await lock(db);
    await ensureSetup(db);
    const id = input.id ?? randomUUID();
    await db
      .insert(sheets)
      .values({ id, name: input.name, kind: input.kind })
      .onConflictDoNothing();
    return getSheet(db, id);
  },
);
