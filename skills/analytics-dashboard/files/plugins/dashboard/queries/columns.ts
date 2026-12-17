import { query, type AppDatabase, type QueryTools } from "@graphed/cloud-sdk";
import { tableInput } from "../inputs.js";
import { readColumns } from "../source-catalog.js";

export default query(
  { input: tableInput },
  async (
    { schema, table },
    { db, tools }: { db: AppDatabase; tools: Pick<QueryTools, "warehouse"> },
  ) => {
    try {
      const { columns, asOf, stale } = await readColumns(
        { schema, table },
        { db, tools },
      );
      return {
        status: columns.length ? ("ready" as const) : ("syncing" as const),
        columns,
        asOf,
        stale,
      };
    } catch {
      return { status: "unavailable" as const, columns: [] };
    }
  },
);
