import type { QueryTools, WarehouseValue } from "@graphed/cloud-sdk";
import { warehouseSchema } from "./settings-shared.js";

export type Warehouse = QueryTools["warehouse"];
const required = [
  "campaign_stats",
  "campaign_history",
  "ad_group_history",
  "ad_group_criterion_history",
  "search_term_keyword_stats",
];
type Source = {
  schema: string;
  tables: string[];
  columns: Map<string, Set<string>>;
};
export function quoteSource(name: string, discovered: readonly string[]) {
  if (!warehouseSchema.safeParse(name).success || !discovered.includes(name))
    throw new Error("Choose a discovered Google Ads warehouse schema.");
  return `\`${name}\``;
}

export async function discover(warehouse: Warehouse, schema = "") {
  const { rows } = await warehouse.query({
    sql: `SELECT table_schema, table_name, column_name FROM information_schema.columns
      WHERE startsWith(table_schema, {prefix:String})
      AND ({schema:String} = '' OR table_schema = {schema:String})
      ORDER BY table_schema, table_name, column_name LIMIT 20000`,
    params: { prefix: "google_ads_", schema },
  });
  const sources = new Map<string, Source>();
  for (const { table_schema, table_name, column_name } of rows) {
    if (
      typeof table_schema !== "string" ||
      !warehouseSchema.safeParse(table_schema).success ||
      typeof table_name !== "string" ||
      typeof column_name !== "string"
    )
      continue;
    const source = sources.get(table_schema) ?? {
      schema: table_schema,
      tables: [],
      columns: new Map<string, Set<string>>(),
    };
    const columns = source.columns.get(table_name) ?? new Set<string>();
    if (!source.columns.has(table_name)) source.tables.push(table_name);
    columns.add(column_name);
    source.columns.set(table_name, columns);
    sources.set(table_schema, source);
  }
  return [...sources.values()];
}
export async function listSources(warehouse: Warehouse, schema = "") {
  return (await discover(warehouse, schema)).map((source) => {
    const missing = required.filter((table) => !source.tables.includes(table));
    return { schema: source.schema, missing, ready: missing.length === 0 };
  });
}

export async function sourceReader(warehouse: Warehouse, schema: string) {
  const sources = schema ? await discover(warehouse, schema) : [];
  const source = sources.find((entry) => entry.schema === schema);
  if (!source) return null;
  const name = quoteSource(
    schema,
    sources.map((entry) => entry.schema),
  );
  return {
    has: (table: string, column?: string) =>
      column
        ? (source.columns.get(table)?.has(column) ?? false)
        : source.tables.includes(table),
    table(table: string) {
      if (!source.tables.includes(table) || !/^[a-z_]+$/.test(table))
        throw new Error("Google Ads warehouse table is unavailable.");
      return `${name}.\`${table}\``;
    },
    async read(sql: string, params?: Record<string, WarehouseValue>) {
      return (await warehouse.query({ sql, params })).rows;
    },
  };
}
export type SourceReader = NonNullable<
  Awaited<ReturnType<typeof sourceReader>>
>;
