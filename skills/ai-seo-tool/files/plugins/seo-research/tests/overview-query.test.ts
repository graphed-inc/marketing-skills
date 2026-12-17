import type { AppSql, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { settings } from "../inputs.js";
import report from "../queries/report.js";
import setup from "../queries/setup.js";

it("loads the overview without rank history, GA4, or full gap reports", async () => {
  const sqlCalls: string[] = [];
  const warehouseCalls: string[] = [];
  const sql: AppSql = async <Row extends SqlRow>(
    parts: TemplateStringsArray,
  ) => {
    const statement = parts.join("?");
    sqlCalls.push(statement);
    const rows: SqlRow[] = statement.includes("count(*)")
      ? [{ tracked: 12 }]
      : statement.includes("SELECT EXISTS")
        ? [{ found: true }]
        : [];
    return rows as Row[];
  };
  const context = {
    sql,
    settings: settings.parse({}),
    tools: {
      warehouse: {
        async query({ sql }: { sql: string }) {
          warehouseCalls.push(sql);
          return { columns: [], rows: [] };
        },
      },
    },
  };
  const result = await report.invoke({ summaryOnly: true }, context);
  expect(result).toMatchObject({
    ranks: { tracked: 12 },
    gap: true,
    siteOverview: null,
    gsc: { connected: false },
  });
  expect(sqlCalls).toHaveLength(4);
  expect(sqlCalls.join(" ")).not.toMatch(/daily_positions|p\.serp|tool_cache/);
  expect(warehouseCalls).toHaveLength(1);
  expect(warehouseCalls[0]).toContain("keyword_site_report_by_site");
});

it("projects only the setup step for the workspace, including before setup exists", async () => {
  const statements: string[] = [];
  let saved: SqlRow[] = [];
  const sql: AppSql = async <Row extends SqlRow>(
    parts: TemplateStringsArray,
  ) => {
    statements.push(parts.join("?"));
    return saved as Row[];
  };
  const ctx = { sql, settings: settings.parse({}) };
  expect(await setup.invoke({ statusOnly: true }, ctx)).toEqual({ step: "site" });
  expect(statements).toHaveLength(1);
  expect(statements[0]).toContain("state->>'step'");

  saved = [{ step: null }];
  expect(await setup.invoke({ statusOnly: true }, ctx)).toEqual({ step: null });
});
