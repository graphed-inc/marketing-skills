import { action } from "@graphed/cloud-sdk";
import { and, eq } from "drizzle-orm";
import { columnRef, concurrency } from "../inputs.js";
import { dependencyOrder } from "../plan.js";
import { assertIdle, sheetColumns } from "../storage.js";
import { columns } from "../tables.js";

export default action(
  { input: columnRef, concurrency },
  async ({ sheetId, columnId }, { db }) => {
    await assertIdle(db);
    const existing = await sheetColumns(db, sheetId);
    const dependents = existing.filter(
      (column) =>
        column.id !== columnId &&
        dependencyOrder(existing, [column.id]).some(
          ({ id }) => id === columnId,
        ),
    );
    if (dependents.length)
      throw new Error(
        `First edit or remove columns that use this column: ${dependents.map(({ name }) => name).join(", ")}.`,
      );
    await db
      .delete(columns)
      .where(and(eq(columns.id, columnId), eq(columns.sheetId, sheetId)));
    return { columnId };
  },
);
