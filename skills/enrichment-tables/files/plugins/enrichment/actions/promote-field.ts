import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { columnRef, concurrency, name } from "../inputs.js";
import type { Cell } from "../model-shared.js";
import { applyCell, identifyCell } from "../plan.js";
import {
  addColumn,
  assertIdle,
  columnCells,
  sheetColumns,
  sheetRows,
} from "../storage.js";
import { cells } from "../tables.js";
import {
  display,
  getPath,
  isEmpty,
  type RowContext,
} from "../template-shared.js";

export default action(
  {
    input: columnRef.extend({ path: z.string().min(1).max(4_000), name }),
    concurrency,
  },
  async ({ sheetId, columnId, path, name }, { db }) => {
    await assertIdle(db);
    const source = (await sheetColumns(db, sheetId)).find(
      ({ id }) => id === columnId,
    );
    if (!source) throw new Error("Source column not found.");
    const column = await addColumn(db, sheetId, {
      name,
      kind: "formula",
      config: { field: { columnId, path } },
    });
    // Populate the new formula from saved results without making provider calls.
    const all = await sheetRows(db, sheetId);
    for (let start = 0; start < all.length; start += 100) {
      const page = all.slice(start, start + 100);
      const sourceResults = new Map(
        (
          await columnCells(
            db,
            source.id,
            page.map(({ id }) => id),
          )
        ).map((cell) => [cell.rowId, cell]),
      );
      const values = page.flatMap((row) => {
        const previous = sourceResults.get(row.id);
        if (previous?.status !== "done") return [];
        const value = getPath(previous.result, path);
        const context: RowContext = new Map();
        applyCell(context, source, previous);
        const { hash, key } = identifyCell(
          row,
          column,
          [...context],
          "promote",
        );
        return [
          {
            rowId: row.id,
            columnId: column.id,
            status: isEmpty(value) ? "not-found" : "done",
            value: display(value),
            result: value ?? null,
            billedMicros: 0,
            error: null,
            runId: "promote",
            attemptKey: key,
            inputHash: hash,
          } satisfies Cell,
        ];
      });
      if (values.length) await db.insert(cells).values(values);
    }
    return column;
  },
);
