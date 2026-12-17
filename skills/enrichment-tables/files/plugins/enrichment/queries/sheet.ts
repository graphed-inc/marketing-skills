import { query } from "@graphed/cloud-sdk";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { sheetRef } from "../inputs.js";
import { MAX_SHEET_ROWS, PAGE_SIZE, type GridCell } from "../model-shared.js";
import {
  getSheet,
  sheetColumns,
  sheetRowCount,
  sheetRows,
} from "../storage.js";
import { cells } from "../tables.js";

export default query(
  {
    input: sheetRef.extend({
      page: z
        .number()
        .int()
        .min(0)
        .max(Math.ceil(MAX_SHEET_ROWS / PAGE_SIZE))
        .default(0),
    }),
  },
  async ({ sheetId, page }, { db }) => {
    const [sheet, columns, found, rowCount] = await Promise.all([
      getSheet(db, sheetId),
      sheetColumns(db, sheetId),
      sheetRows(db, sheetId)
        .limit(PAGE_SIZE + 1)
        .offset(page * PAGE_SIZE),
      sheetRowCount(db, sheetId),
    ]);
    const pageRows = found.slice(0, PAGE_SIZE);
    const states = pageRows.length
      ? await db
          .select({
            rowId: cells.rowId,
            columnId: cells.columnId,
            status: cells.status,
            value: cells.value,
          })
          .from(cells)
          .where(
            inArray(
              cells.rowId,
              pageRows.map(({ id }) => id),
            ),
          )
      : [];
    const byRow = new Map<string, Record<string, GridCell>>();
    for (const { rowId, columnId, status, value } of states) {
      const grid = byRow.get(rowId) ?? {};
      Object.defineProperty(grid, columnId, {
        enumerable: true,
        value: { status, value },
      });
      byRow.set(rowId, grid);
    }
    return {
      sheet: { ...sheet, rowCount },
      inputNames: sheet.inputNames,
      columns,
      rows: pageRows.map((row) => ({ ...row, cells: byRow.get(row.id) ?? {} })),
      hasMore: found.length > PAGE_SIZE,
    };
  },
);
