import { expectStructuralSchema } from "./structural-schema.js";
import type { QueryTools } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { boardInput } from "../inputs.js";
import { boardLayout, histogram, priorWindow } from "../series.js";
import { initialSetup, setupTransition } from "../setup.js";
import {
  parseSuggestions,
  suggestionEstimate,
  suggestionRequest,
} from "../suggestions.js";
import { classifyColumn, minorUnitMeasure } from "../columns.js";
import { discoverSources, loadBoard, quoteIdentifier } from "../warehouse.js";

const columns = [
  { name: "occurred at", type: "Nullable(DateTime64(3))" },
  { name: "order_id", type: "UInt64" },
  { name: "net`sales", type: "Nullable(Decimal(18, 2))" },
  { name: "channel", type: "LowCardinality(String)" },
  { name: "counts", type: "Array(UInt32)" },
];
const catalog = [
  {
    schema: "shopify_demo",
    table: "orders",
    columns: columns.map(({ name, type }) => classifyColumn(name, type)),
  },
];
const proposal = {
  title: "Order revenue",
  schema: "shopify_demo",
  table: "orders",
  dateColumn: "occurred at",
  measure: { kind: "sum", column: "net`sales" },
  groupBy: "channel",
};
const config = boardInput.parse(proposal);
const window = { start: "2026-03-01", end: "2026-03-03" };

it("classifies scalar dates, identifiers, measures, strings and arrays", () => {
  expect(catalog[0]?.columns.map(({ kind }) => kind)).toEqual([
    "datetime",
    "identifier",
    "measure",
    "string",
    "other",
  ]);
  expect(classifyColumn("DAY", "Date32").kind).toBe("date");
  expect(classifyColumn("ID", "Int64").kind).toBe("identifier");
});

it("uses the grouped A layout only when a breakdown is selected", () => {
  expect(boardLayout(config)).toBe("A");
  expect(boardLayout({ ...config, groupBy: undefined })).toBe("B");
});

it("quotes only exact allowlisted identifiers and escapes ClickHouse delimiters", () => {
  expect(quoteIdentifier("net`sales", ["net`sales"])).toBe("`net\\`sales`");
  expect(quoteIdentifier("a\\b", ["a\\b"])).toBe("`a\\\\b`");
  for (const input of [
    "x`; DROP TABLE orders",
    "orders --",
    "orders.orders",
    "ORDERS",
  ]) {
    expect(() => quoteIdentifier(input, ["orders"])).toThrow(/allowlist/i);
  }
});

it("discovers metadata before querying rows and binds all dates, limits and filter values", async () => {
  const query = vi.fn<QueryTools["warehouse"]["query"]>(async ({ sql }) => ({
    columns: [],
    rows: sql.includes("information_schema.columns")
      ? columns.map(({ name, type }) => ({
          table_schema: "shopify_demo",
          table_name: "orders",
          column_name: name,
          data_type: type,
        }))
      : sql.includes("GROUP BY day")
        ? [
            { day: "2026-03-01", value: "12.5" },
            { day: "2026-02-28", value: 10 },
          ]
        : [],
  }));
  const value = "Retail' OR 1 = 1 --";
  const result = await loadBoard(
    { query },
    { ...config, filters: [{ column: "channel", value }] },
    window,
  );
  expect(result).toMatchObject({
    status: "ready",
    total: 12.5,
    previous: 10,
    delta: 0.25,
    series: {
      sparkline: [12.5],
      distribution: [{ start: 12.5, end: 12.5, count: 1 }],
    },
  });
  expect(query.mock.calls[0]?.[0].params).toMatchObject({
    schema: "shopify_demo",
    table: "orders",
  });
  const dataQueries = query.mock.calls.slice(1).map(([request]) => request);
  expect(dataQueries.length).toBeGreaterThan(1);
  for (const { sql, params } of dataQueries) {
    expect(sql).toContain("`shopify_demo`.`orders`");
    expect(sql).toContain("sum(records.`net\\`sales`)");
    expect(sql).not.toContain(value);
    expect(sql).not.toContain(window.start);
    expect(params).toMatchObject({
      start: window.start,
      end: window.end,
      filter0: value,
      limit: expect.any(Number),
    });
  }
  expect(query.mock.calls[1]?.[0].params).toMatchObject({
    priorStart: "2026-02-26",
  });
  query.mockClear();
  await expect(
    loadBoard({ query }, { ...config, dateColumn: "x` OR 1=1" }, window),
  ).rejects.toThrow(/date column/i);
  expect(query).toHaveBeenCalledTimes(1);
});

it("uses the previous inclusive window across month and leap-day boundaries", () => {
  expect(priorWindow("2024-03-01", "2024-03-03")).toEqual({
    start: "2024-02-27",
    end: "2024-02-29",
  });
  expect(priorWindow("2026-01-01", "2026-01-01")).toEqual({
    start: "2025-12-31",
    end: "2025-12-31",
  });
});

it("counts all daily values into contiguous histogram buckets, including equal values", () => {
  expect(histogram([])).toEqual([]);
  expect(histogram([4, 4])).toEqual([{ start: 4, end: 4, count: 2 }]);
  expect(histogram([-2, 1, 3, 4], 2)).toEqual([
    { start: -2, end: 1, count: 1 },
    { start: 1, end: 4, count: 3 },
  ]);
});

it("accepts verified suggestions and rejects invented schemas, identifiers and invalid output", () => {
  expect(parseSuggestions([proposal], catalog)).toEqual([config]);
  expect(
    parseSuggestions([{ ...proposal, groupBy: null }], catalog)[0]?.groupBy,
  ).toBeUndefined();
  expect(() => parseSuggestions({ boards: [proposal] }, catalog)).toThrow();
  expect(() =>
    parseSuggestions(
      [
        {
          ...proposal,
          filters: [{ column: "channel", value: "Invented value" }],
        },
      ],
      catalog,
    ),
  ).toThrow(/filters/);
  expect(() =>
    parseSuggestions(
      Array.from({ length: 4 }, () => proposal),
      catalog,
    ),
  ).toThrow();
  expect(() =>
    parseSuggestions([{ ...proposal, schema: "fake" }], catalog),
  ).toThrow(/allowlist/i);
  expect(() =>
    parseSuggestions(
      [{ ...proposal, measure: { kind: "sum", column: "order_id" } }],
      catalog,
    ),
  ).toThrow(/measure/i);
});

it("estimates a first AI call and includes repair in the maximum", () => {
  const estimate = suggestionEstimate([
    {
      schema: "sales",
      table: "orders",
      columns: [classifyColumn("day", "Date")],
    },
  ]);
  expect(estimate).toMatchObject({
    llmCalls: 1,
    toolCredits: 0,
    aiEstimated: true,
    credits: 0.0285,
    maxCredits: 0.132,
  });
});

it("persists wizard selections and requires confirmation for suggestions", () => {
  const source = setupTransition(initialSetup(), {
    step: "table",
    values: { schema: config.schema },
  });
  const table = setupTransition(source, {
    step: "measure",
    values: { ...source.values, table: config.table },
  });
  const values = {
    ...table.values,
    title: config.title,
    dateColumn: config.dateColumn,
    metric: "net`sales",
    fingerprint: "estimate-key",
  };
  const preview = setupTransition(table, { step: "preview", values });
  const suggest = setupTransition(preview, { step: "suggest", values });
  expect(() =>
    setupTransition(suggest, { ...suggest, pending: "attempt" }),
  ).toThrow(/confirm/i);
  expect(
    setupTransition(suggest, {
      ...suggest,
      pending: "attempt",
      confirmed: true,
    }).pending,
  ).toBe("attempt");
  expect(
    setupTransition(suggest, {
      step: null,
      values: { ...values, boardId: "saved" },
    }),
  ).toMatchObject({ step: null, values: { boardId: "saved" } });
});

it("groups warehouse metadata by schema without using system tables", async () => {
  const query = vi.fn<QueryTools["warehouse"]["query"]>().mockResolvedValue({
    columns: ["table_schema", "table_name"],
    rows: [
      { table_schema: "ga4_demo", table_name: "events" },
      { table_schema: "ga4_demo", table_name: "sessions" },
      { table_schema: "shopify_demo", table_name: "orders" },
    ],
  });
  await expect(discoverSources({ query })).resolves.toEqual([
    { schema: "ga4_demo", tables: ["events", "sessions"] },
    { schema: "shopify_demo", tables: ["orders"] },
  ]);
  expect(query).toHaveBeenCalledWith({
    sql: expect.stringContaining("information_schema.columns"),
    params: {
      excluded: ["system", "INFORMATION_SCHEMA", "information_schema"],
      limit: 1000,
    },
  });
});

it("uses the weekday-hour query only for an ungrouped DateTime board", async () => {
  const query = vi.fn<QueryTools["warehouse"]["query"]>(async ({ sql }) => ({
    columns: [],
    rows: sql.includes("information_schema.columns")
      ? columns.map(({ name, type }) => ({
          table_schema: "shopify_demo",
          table_name: "orders",
          column_name: name,
          data_type: type,
        }))
      : sql.includes("toHour(")
        ? [{ weekday: "7", hour: 14, value: 4 }]
        : [{ day: "2026-03-01", value: 4 }],
  }));
  const result = await loadBoard(
    { query },
    { ...config, groupBy: undefined, measure: { kind: "count" } },
    window,
  );
  expect(result).toMatchObject({
    status: "ready",
    total: 4,
    groups: [],
    matrix: [],
    hourly: [{ weekday: 7, hour: 14, value: 4 }],
  });
  expect(query).toHaveBeenCalledTimes(3);
  expect(query.mock.calls[2]?.[0]).toMatchObject({
    sql: expect.stringContaining("count() AS value"),
    params: { ...window, limit: 168 },
  });
});

it("does not query row data when the source table is absent", async () => {
  const query = vi
    .fn<QueryTools["warehouse"]["query"]>()
    .mockResolvedValue({ columns: [], rows: [] });
  await expect(loadBoard({ query }, config, window)).resolves.toMatchObject({
    status: "syncing",
    config,
  });
  expect(query).toHaveBeenCalledTimes(1);
});

it("includes the board suggestions schema in the paid request", () => {
  const { schema } = suggestionRequest(catalog);
  expectStructuralSchema(schema);
  expect(schema?.type).toBe("array");
});

it("sums Stripe minor-unit amounts in major units, per row currency", async () => {
  const stripeColumns = [
    { name: "created", type: "DateTime64(3)" },
    { name: "amount", type: "Int64" },
    { name: "currency", type: "LowCardinality(String)" },
    { name: "status", type: "String" },
  ];
  const query = vi.fn<QueryTools["warehouse"]["query"]>(async ({ sql }) => ({
    columns: [],
    rows: sql.includes("information_schema.columns")
      ? stripeColumns.map(({ name, type }) => ({
          table_schema: "stripe_fernhouse",
          table_name: "charge",
          column_name: name,
          data_type: type,
        }))
      : [],
  }));
  await loadBoard(
    { query },
    boardInput.parse({
      title: "Charge Summary",
      schema: "stripe_fernhouse",
      table: "charge",
      dateColumn: "created",
      measure: { kind: "sum", column: "amount" },
    }),
    window,
  );
  const sql = query.mock.calls[1]?.[0].sql ?? "";
  // 12345 cents must total 123.45, and JPY has no minor unit.
  expect(sql).toContain(
    "sum(records.`amount` / if(lowerUTF8(toString(records.`currency`)) IN (",
  );
  expect(sql).toContain("'jpy'");
});

it("leaves non-Stripe and non-amount measures unscaled", () => {
  const cols = [
    classifyColumn("amount", "Int64"),
    classifyColumn("quantity", "Int64"),
    classifyColumn("currency", "String"),
  ];
  expect(minorUnitMeasure("shopify_demo", "amount", cols)).toBeNull();
  expect(minorUnitMeasure("stripe_fernhouse", "quantity", cols)).toBeNull();
  expect(minorUnitMeasure("stripe_fernhouse", "amount", cols)).toEqual({
    currency: "currency",
  });
  expect(
    minorUnitMeasure("stripe_fernhouse", "amount_refunded", [
      classifyColumn("amount_refunded", "Nullable(Int64)"),
    ]),
  ).toEqual({ currency: null });
  expect(
    minorUnitMeasure("stripe_fernhouse", "amount", [
      classifyColumn("amount", "Float64"),
    ]),
  ).toBeNull();
});
