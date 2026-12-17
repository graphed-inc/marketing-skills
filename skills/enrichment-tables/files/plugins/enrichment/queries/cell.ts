import { query } from "@graphed/cloud-sdk";
import { and, eq } from "drizzle-orm";
import { columnRef, key } from "../inputs.js";
import { cells, columns, rows } from "../tables.js";

export default query(
  { input: columnRef.extend({ rowId: key }) },
  async ({ sheetId, rowId, columnId }, { db }) => {
    const [result] = await db
      .select({ cell: cells })
      .from(cells)
      .innerJoin(rows, eq(cells.rowId, rows.id))
      .innerJoin(columns, eq(cells.columnId, columns.id))
      .where(
        and(
          eq(cells.rowId, rowId),
          eq(cells.columnId, columnId),
          eq(rows.sheetId, sheetId),
          eq(columns.sheetId, sheetId),
        ),
      );
    return result?.cell ?? null;
  },
);
