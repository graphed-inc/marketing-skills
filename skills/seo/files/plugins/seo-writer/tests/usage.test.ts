import type { AppSql, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { fitsDailyBudget } from "../budget.js";
import { spentToday } from "../usage-storage.js";

it("counts billed LLM spend and leaves unbilled legacy rows out", async () => {
  const rows = [
    { tool: "llm:legacy", billed: null, estimated: 10_000 },
    { tool: "llm:current", billed: 3_000, estimated: 0 },
    { tool: "dataforseo:serp", billed: 2_000, estimated: 2_000 },
  ];
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
  ) => {
    const query = statement.join("?");
    const scoped = query.includes("tool NOT LIKE 'llm:%'")
      ? rows.filter(({ tool }) => !tool.startsWith("llm:"))
      : rows;
    const micros = scoped.reduce(
      (total, row) => total + (row.billed ?? 0),
      0,
    );
    const result: SqlRow[] = [{ micros: String(micros) }];
    return result as Row[];
  };
  const spent = await spentToday(sql, "default");
  expect(spent).toBe(5_000);
  expect(fitsDailyBudget(1, spent, 8_000)).toBe(false);
});
