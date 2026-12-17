import { query } from "@graphed/cloud-sdk";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { sheetRef } from "../inputs.js";
import { getSheet, sheetColumns, sheetRows } from "../storage.js";
import { cells } from "../tables.js";
import { toCsv } from "../template-shared.js";

const MAX_EXPORT_BYTES = 2_000_000;

export default query(
  { input: sheetRef.extend({ page: z.number().int().min(0).optional() }) },
  async ({ sheetId, page }, { db }) => {
    const output = await getSheet(db, sheetId);
    const columns = await sheetColumns(db, sheetId);
    const rows =
      page === undefined
        ? await sheetRows(db, sheetId)
        : await sheetRows(db, sheetId)
            .limit(25)
            .offset(page * 25);
    const values = new Map<string, string>();
    for (let start = 0; start < rows.length; start += 100) {
      const batch = await db
        .select({
          rowId: cells.rowId,
          columnId: cells.columnId,
          value: cells.value,
        })
        .from(cells)
        .where(
          inArray(
            cells.rowId,
            rows.slice(start, start + 100).map(({ id }) => id),
          ),
        );
      for (const cell of batch)
        values.set(`${cell.rowId}:${cell.columnId}`, cell.value);
    }
    const csv = toCsv([
      [...output.inputNames, ...columns.map(({ name }) => name)],
      ...rows.map((row) => [
        ...output.inputNames.map((name) =>
          Object.hasOwn(row.input, name) ? row.input[name] : "",
        ),
        ...columns.map(({ id }) => values.get(`${row.id}:${id}`) ?? ""),
      ]),
    ]);
    if (Buffer.byteLength(csv) > MAX_EXPORT_BYTES)
      throw new Error("This export exceeds 2 MB. Export a page at a time.");
    return { csv };
  },
);
