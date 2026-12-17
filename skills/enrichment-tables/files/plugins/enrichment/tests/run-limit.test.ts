import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { stableHash } from "../plan.js";
import { issueQuote } from "../quote.js";
import { prepareQuote } from "../quotes-storage.js";
import { settings } from "../settings-shared.js";
import { addRowsWorkflow, columnWorkflow } from "../workflows/runs.js";
import { company } from "./examples.js";

it.each([false, true])(
  "marks every row at the daily limit (automatic: %s)",
  async (automatic) => {
    const config = settings.parse({ dailyCreditLimit: 0 });
    const runId = "workflow";
    const sheetId = "sheet";
    const column = { ...company, autoUpdate: automatic };
    const inputs = Array.from({ length: 27 }, () => ({ Domain: "acme.test" }));
    const ids = inputs.map((_, index) => stableHash([sheetId, runId, index]));
    const cells = new Map<string, string>();
    let owner: string | null = null;
    const db = drizzle(async (statement, params) => {
      if (
        statement.startsWith(
          'update "enrichment"."setup" set "active_run_id" =',
        )
      )
        owner = typeof params[0] === "string" ? params[0] : null;
      if (statement.startsWith('insert into "enrichment"."cells"')) {
        if (statement.includes("do nothing")) {
          for (const id of ids) cells.set(id, "queued");
        } else if (
          typeof params[0] === "string" &&
          typeof params[2] === "string"
        ) {
          cells.set(params[0], params[2]);
        }
      }
      if (statement.includes('from "enrichment"."sheets"'))
        return {
          rows: [[sheetId, "Companies", "companies", ["Domain"], "2026-12-12"]],
        };
      if (statement.includes('from "enrichment"."columns"'))
        return {
          rows: [
            [
              column.id,
              sheetId,
              column.name,
              column.position,
              column.kind,
              column.config,
              null,
              automatic,
            ],
          ],
        };
      if (statement.includes('from "enrichment"."setup"')) {
        if (statement.includes("EXISTS"))
          return {
            rows: [[owner, new Date(Date.now() + 60_000).toISOString(), false]],
          };
        if (statement.startsWith('select "quote_secret"'))
          return { rows: [["secret"]] };
        return {
          rows: [
            [
              "default",
              "done",
              "secret",
              sheetId,
              [],
              null,
              owner,
              null,
              config,
            ],
          ],
        };
      }
      if (statement.includes('from "enrichment"."rows"')) {
        if (statement.includes("md5"))
          return { rows: ids.map((id) => [id, "fingerprint"]) };
        return {
          rows: ids.flatMap((id, index) =>
            params.includes(id) ? [[id, sheetId, index, inputs[index]]] : [],
          ),
        };
      }
      if (
        statement.includes('from "enrichment"."tool_calls"') &&
        statement.startsWith('select "run_id"')
      )
        return { rows: [[runId]] };
      return { rows: [] };
    });
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing step context");
    const call = vi.fn();
    const context = {
      db,
      settings: config,
      tools: { call },
      sql: async () => [],
    };
    const contextKey = Symbol.for("graphed.workflow.context");
    const original = Reflect.get(globalThis, contextKey);
    try {
      Reflect.set(
        globalThis,
        contextKey,
        (callback: (value: typeof context) => Promise<object>) =>
          callback(context),
      );
      await storage.run(
        { workflowMetadata: { workflowRunId: runId } },
        async () => {
          if (automatic) {
            expect(await addRowsWorkflow({ sheetId, rows: inputs })).toEqual({
              rowIds: ids,
            });
          } else {
            const selection = {
              kind: "column" as const,
              sheetId,
              columnIds: [column.id],
              mode: "all" as const,
            };
            const quote = await prepareQuote(db, config, selection);
            const result = await columnWorkflow({
              ...selection,
              token: issueQuote(quote.secret, quote.request),
              confirmed: true,
            });
            expect(result).toEqual({ done: 0, skippedLimit: 27, rowCount: 27 });
          }
        },
      );
      expect([...cells]).toEqual(ids.map((id) => [id, "skipped-limit"]));
      expect(call).not.toHaveBeenCalled();
    } finally {
      Reflect.set(globalThis, contextKey, original);
    }
  },
);
