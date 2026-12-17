import {
  canGroup,
  classifyColumn,
  minorUnitMeasure,
  zeroDecimalCurrencies,
} from "./columns.js";
import type { QueryTools, WarehouseValue } from "@graphed/cloud-sdk";
import {
  column,
  identifier,
  type BoardConfig,
  type Catalog,
  type Column,
} from "./inputs.js";
import {
  chartSeries,
  priorWindow,
  type BoardData,
  type Daily,
  type Group,
  type Hourly,
  type Matrix,
  type Window,
} from "./series.js";

type Warehouse = QueryTools["warehouse"];
const sourceLimit = 1000;
const columnLimit = 1000;
const catalogLimit = 400;
const excluded = ["system", "INFORMATION_SCHEMA", "information_schema"];
const metadata = `FROM information_schema.columns
  WHERE NOT startsWith(column_name, '_fivetran')
    AND table_schema NOT IN {excluded:Array(String)}`;

export class InvalidBoard extends Error {}

export function quoteIdentifier(value: string, allowlist: readonly string[]) {
  if (
    !allowlist.includes(value) ||
    !identifier.safeParse(value).success ||
    /%\(\w+\)s/.test(value)
  )
    throw new InvalidBoard("Identifier is outside the warehouse allowlist.");
  return "\`" + value.replace(/[\\`]/g, "\\$&") + "\`";
}

export async function discoverSources(warehouse: Warehouse) {
  const { rows } = await warehouse.query({
    sql: `SELECT DISTINCT table_schema, table_name ${metadata}
      ORDER BY table_schema, table_name LIMIT {limit:UInt32}`,
    params: { excluded, limit: sourceLimit },
  });
  const sources = new Map<string, string[]>();
  for (const { table_schema, table_name } of rows) {
    if (typeof table_schema !== "string" || typeof table_name !== "string")
      continue;
    const tables = sources.get(table_schema) ?? [];
    tables.push(table_name);
    sources.set(table_schema, tables);
  }
  return Array.from(sources, ([schema, tables]) => ({ schema, tables }));
}

export async function discoverColumns(
  warehouse: Warehouse,
  schema: string,
  table: string,
) {
  const result = await warehouse.query({
    sql: `SELECT table_schema, table_name, column_name, data_type ${metadata}
      AND table_schema = {schema:String} AND table_name = {table:String}
      ORDER BY ordinal_position LIMIT {limit:UInt32}`,
    params: { schema, table, excluded, limit: columnLimit },
  });
  return result.rows.flatMap(
    ({ table_schema, table_name, column_name, data_type }) => {
      if (table_schema !== schema || table_name !== table) return [];
      if (typeof column_name !== "string" || typeof data_type !== "string")
        return [];
      const parsed = column.safeParse(classifyColumn(column_name, data_type));
      return parsed.success ? [parsed.data] : [];
    },
  );
}

export async function discoverCatalog(
  warehouse: Warehouse,
  schema: string,
): Promise<Catalog> {
  const { rows } = await warehouse.query({
    sql: `SELECT table_name, column_name, data_type ${metadata}
      AND table_schema = {schema:String} ORDER BY table_name, ordinal_position LIMIT {limit:UInt32}`,
    params: { schema, excluded, limit: catalogLimit },
  });
  const catalog = new Map<string, Column[]>();
  for (const { table_name, column_name, data_type } of rows) {
    if (
      typeof table_name !== "string" ||
      typeof column_name !== "string" ||
      typeof data_type !== "string"
    )
      continue;
    const parsed = column.safeParse(classifyColumn(column_name, data_type));
    if (!parsed.success) continue;
    const columns = catalog.get(table_name) ?? [];
    columns.push(parsed.data);
    catalog.set(table_name, columns);
  }
  return Array.from(catalog, ([table, columns]) => ({
    schema,
    table,
    columns,
  })).filter(({ columns }) =>
    columns.some(({ kind }) => kind === "date" || kind === "datetime"),
  );
}

export function validateBoard(config: BoardConfig, catalog: Catalog) {
  const entry = catalog.find(
    ({ schema, table }) => config.schema === schema && config.table === table,
  );
  if (!entry?.columns.length)
    throw new InvalidBoard("Table is outside the warehouse allowlist.");
  const { columns } = entry;
  const date = columns.find(({ name }) => name === config.dateColumn);
  if (!date || (date.kind !== "date" && date.kind !== "datetime"))
    throw new InvalidBoard("Choose a date column from this table.");
  const measure = config.measure;
  if (
    measure.kind === "sum" &&
    !columns.some(
      ({ name, kind }) => name === measure.column && kind === "measure",
    )
  )
    throw new InvalidBoard("Choose a numeric measure from this table.");
  const groups = columns.filter(canGroup);
  if (config.groupBy && !groups.some(({ name }) => name === config.groupBy))
    throw new InvalidBoard("Choose a group-by column from this table.");
  for (const filter of config.filters) {
    if (!groups.some(({ name }) => name === filter.column))
      throw new InvalidBoard("Choose a filter column from this table.");
  }
  quoteIdentifier(config.schema, [entry.schema]);
  quoteIdentifier(config.table, [entry.table]);
  for (const name of [
    config.dateColumn,
    ...(measure.kind === "sum" ? [measure.column] : []),
    ...(config.groupBy ? [config.groupBy] : []),
    ...config.filters.map((filter) => filter.column),
  ])
    quoteIdentifier(
      name,
      columns.map((column) => column.name),
    );
  return { entry, date };
}

export async function verifyBoard(warehouse: Warehouse, config: BoardConfig) {
  const columns = await discoverColumns(warehouse, config.schema, config.table);
  validateBoard(config, [
    { schema: config.schema, table: config.table, columns },
  ]);
}

function numeric(value: WarehouseValue | undefined) {
  const number =
    typeof value === "string" || typeof value === "number" ? Number(value) : 0;
  return Number.isFinite(number) ? number : 0;
}

function minorUnitValue(
  value: string,
  minor: { currency: string | null } | null,
  quoteColumn: (name: string) => string,
) {
  if (!minor) return value;
  if (!minor.currency) return `${value} / 100`;
  const zero = zeroDecimalCurrencies.map((code) => `'${code}'`).join(", ");
  return `${value} / if(lowerUTF8(toString(${quoteColumn(minor.currency)})) IN (${zero}), 1, 100)`;
}

export async function loadBoard(
  warehouse: Warehouse,
  config: BoardConfig,
  window: Window,
): Promise<BoardData> {
  const base = { config, ...window };
  const { schema, table, measure } = config;
  const columns = await discoverColumns(warehouse, schema, table);
  if (!columns.length) return { ...base, status: "syncing" };
  const { entry, date } = validateBoard(config, [{ schema, table, columns }]);
  const names = entry.columns.map(({ name }) => name);
  const quoteColumn = (name: string) =>
    `records.${quoteIdentifier(name, names)}`;
  const source = `${quoteIdentifier(schema, [entry.schema])}.${quoteIdentifier(table, [entry.table])}`;
  const dateId = quoteColumn(date.name);
  const day = `toDate32(${dateId})`;
  const aggregate =
    measure.kind === "count"
      ? "count()"
      : `sum(${minorUnitValue(quoteColumn(measure.column), minorUnitMeasure(schema, measure.column, entry.columns), quoteColumn)})`;
  const params: Record<string, WarehouseValue> = { ...window };
  const filters = config.filters
    .map(({ column, value }, index) => {
      const key = `filter${index}`;
      params[key] = value;
      return ` AND toString(${quoteColumn(column)}) = {${key}:String}`;
    })
    .join("");
  const current = `${day} BETWEEN toDate32({start:String}) AND toDate32({end:String})${filters}`;
  const prior = priorWindow(window.start, window.end);
  const rowLimit = "LIMIT {limit:UInt32}";
  const dailyQuery = warehouse.query({
    sql: `SELECT ${day} AS day, ${aggregate} AS value FROM ${source} AS records
      WHERE ${day} BETWEEN toDate32({priorStart:String}) AND toDate32({end:String})${filters}
      GROUP BY day ORDER BY day ${rowLimit}`,
    params: { ...params, priorStart: prior.start, limit: 732 },
  });
  const group = config.groupBy
    ? `ifNull(toString(${quoteColumn(config.groupBy)}), '(none)')`
    : null;
  const groupQuery = group
    ? warehouse.query({
        sql: `SELECT ${group} AS label, ${aggregate} AS value FROM ${source} AS records
      WHERE ${current} GROUP BY label ORDER BY value DESC, label ${rowLimit}`,
        params: { ...params, limit: 8 },
      })
    : null;
  const matrixQuery = group
    ? warehouse.query({
        sql: `WITH top_groups AS (
      SELECT ${group} AS label FROM ${source} AS records WHERE ${current}
      GROUP BY label ORDER BY ${aggregate} DESC, label LIMIT {groups:UInt32}
    )
    SELECT ${group} AS label, subtractDays(${day}, toDayOfWeek(${day}) - 1) AS week, ${aggregate} AS value
    FROM ${source} AS records WHERE ${current} AND ${group} IN (SELECT label FROM top_groups)
    GROUP BY label, week ORDER BY week, label ${rowLimit}`,
        params: { ...params, groups: 6, limit: 324 },
      })
    : null;
  const hourQuery =
    !group && date.kind === "datetime"
      ? warehouse.query({
          sql: `SELECT toDayOfWeek(${dateId}) AS weekday, toHour(${dateId}) AS hour, ${aggregate} AS value
      FROM ${source} AS records WHERE ${current} GROUP BY weekday, hour ORDER BY weekday, hour ${rowLimit}`,
          params: { ...params, limit: 168 },
        })
      : null;
  const [days, breakdown, matrixRows, hourRows] = await Promise.all([
    dailyQuery,
    groupQuery,
    matrixQuery,
    hourQuery,
  ]);
  const daily: Daily[] = [];
  let previous = 0;
  for (const row of days.rows) {
    if (typeof row.day !== "string") continue;
    const day = row.day.slice(0, 10);
    const value = numeric(row.value);
    if (day >= window.start && day <= window.end) daily.push({ day, value });
    else if (day >= prior.start && day <= prior.end) previous += value;
  }
  if (!daily.length) return { ...base, status: "empty" };
  const total = daily.reduce((sum, row) => sum + row.value, 0);
  const groups: Group[] = (breakdown?.rows ?? []).flatMap(({ label, value }) =>
    typeof label === "string" ? [{ label, value: numeric(value) }] : [],
  );
  const matrix: Matrix[] = (matrixRows?.rows ?? []).flatMap(
    ({ label, week, value }) =>
      typeof label === "string" && typeof week === "string"
        ? [{ label, week: week.slice(0, 10), value: numeric(value) }]
        : [],
  );
  const hourly: Hourly[] = (hourRows?.rows ?? []).map(
    ({ weekday, hour, value }) => ({
      weekday: numeric(weekday),
      hour: numeric(hour),
      value: numeric(value),
    }),
  );
  return {
    ...base,
    status: "ready",
    daily,
    total,
    previous,
    delta: previous ? (total - previous) / Math.abs(previous) : null,
    series: chartSeries(daily, groups, total, window),
    groups,
    matrix,
    hourly,
  };
}
