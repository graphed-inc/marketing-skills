import type { QueryTools } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import sources from "../queries/sources.js";

const tables = [
  { table_schema: "ga4_fernhouse_example", table_name: "properties" },
  { table_schema: "ga4_fernhouse_test", table_name: "properties" },
  { table_schema: "ga4_a1b2c3", table_name: "properties" },
  {
    table_schema: "gsc_fernhouse_example",
    table_name: "keyword_site_report_by_site",
  },
  { table_schema: "gsc_mixed", table_name: "keyword_site_report_by_site" },
  { table_schema: "stripe_j1k2l3", table_name: "charge" },
];

function fixture(
  domain?: string,
  accountId?: string,
  domainSchemas?: string[],
) {
  const query = vi.fn<QueryTools["warehouse"]["query"]>().mockResolvedValue({
    columns: ["table_schema", "table_name"],
    rows: tables,
  });
  let stored: [{ schema: string; tables: string[] }[], string] | undefined;
  const db = drizzle(async (statement, params) => {
    if (statement.startsWith("insert"))
      stored = [JSON.parse(params[1]), params[2]];
    return {
      rows: statement.startsWith('select "sources"') && stored ? [stored] : [],
    };
  });
  return {
    db,
    settings: { domain, domainSchemas },
    user: accountId ? { accountId, userId: "member" } : null,
    tools: { warehouse: { query } },
  };
}

it("identifies schemas specific to the configured site using one account-scoped metadata query", async () => {
  const context = fixture("fernhouse.example");
  const result = await sources.invoke({}, context);
  const calls = context.tools.warehouse.query.mock.calls.map(
    ([request]) => request.sql,
  );
  expect(calls, calls.join("\n")).toHaveLength(1);
  expect(calls[0]?.match(/\bFROM\s+\S+/gi)).toEqual([
    "FROM information_schema.columns",
  ]);
  expect(result).toMatchObject({
    status: "ready",
    domain: "fernhouse.example",
    sources: tables.map(({ table_schema: schema, table_name }) => ({
      schema,
      tables: [table_name],
      matchesDomain:
        schema === "ga4_fernhouse_example" ||
        schema === "gsc_fernhouse_example",
    })),
  });
});

it("matches a catalog schema explicitly associated with the App's domain", async () => {
  const context = fixture("fernhouse.example", "configured-account", [
    "ga4_a1b2c3",
    "missing_schema",
  ]);
  const result = await sources.invoke({}, context);
  expect(
    result.sources
      .filter(({ matchesDomain }) => matchesDomain)
      .map(({ schema }) => schema),
  ).toEqual(["ga4_fernhouse_example", "ga4_a1b2c3", "gsc_fernhouse_example"]);

  const unconfigured = await sources.invoke(
    {},
    fixture("fernhouse.example", "configured-account"),
  );
  expect(
    unconfigured.sources.find(({ schema }) => schema === "ga4_a1b2c3"),
  ).toMatchObject({ matchesDomain: false });
});

it("leaves every schema unverified when the App has no site configured", async () => {
  const context = fixture(undefined, undefined, ["ga4_a1b2c3"]);
  const result = await sources.invoke({}, context);
  expect(result).toMatchObject({
    status: "ready",
    domain: null,
    sources: tables.map(({ table_schema: schema }) => ({
      schema,
      matchesDomain: false,
    })),
  });
  expect(context.tools.warehouse.query).toHaveBeenCalledTimes(1);
});

it("retries discovery after a warehouse error", async () => {
  const context = fixture("fernhouse.example", "retry-account");
  context.tools.warehouse.query.mockRejectedValueOnce(
    new Error("Warehouse unavailable"),
  );
  await expect(sources.invoke({}, context)).resolves.toMatchObject({
    status: "unavailable",
  });
  await expect(sources.invoke({}, context)).resolves.toMatchObject({
    status: "ready",
  });
  expect(context.tools.warehouse.query).toHaveBeenCalledTimes(2);
});
