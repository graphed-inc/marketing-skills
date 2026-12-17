import type { AppSql, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import removeQueue from "../actions/remove-queue.js";
import { settings } from "../inputs.js";
import queue from "../queries/queue.js";

function recorder() {
  const statements: string[] = [];
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
  ) => {
    const query = statement.join("?").replace(/\s+/g, " ");
    statements.push(query);
    const rows: SqlRow[] = query.includes('"seo-research".projects')
      ? [
          {
            id: "default",
            domain: "example.com",
            location: 2840,
            language: "en",
            gscSite: null,
          },
        ]
      : query.startsWith(' UPDATE "seo-writer".queue')
        ? [{ id: "item" }]
        : [];
    return rows as Row[];
  };
  return { sql, statements };
}

const ended = "run.status IN ('completed', 'failed', 'cancelled')";

it("shows an item as running only while its run can still finish it", async () => {
  const { sql, statements } = recorder();
  await queue.handler(
    { limit: 10, offset: 0 },
    { sql, settings: settings.parse({}) },
  );
  const list = statements.find((query) => query.includes("active_run"));
  expect(list).toContain("workflow.workflow_runs");
  expect(list).toContain(ended);
  expect(list).toContain("q.updated_at >= now() - interval '1 hour'");
});

it("removes an item whose run was cancelled", async () => {
  const { sql, statements } = recorder();
  await removeQueue.handler(
    { itemId: "item" },
    { sql, settings: settings.parse({}) },
  );
  expect(statements.join()).toContain(ended);
});
