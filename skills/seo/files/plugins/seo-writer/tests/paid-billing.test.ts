import { AsyncLocalStorage } from "node:async_hooks";
import type { AppSql, WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { serpTool } from "../brief.js";
import { organicSerp } from "./fixtures.js";
import { cachedToolCall } from "../workflows/paid-tools.js";

it.each(["success", "generic failure", "oversized result"])(
  "records the charge and surfaces oversized results (%s)",
  async (scenario) => {
    const fails = scenario !== "success";
    const oversized = scenario === "oversized result";
    const reservations: WarehouseValue[][] = [];
    const cache: WarehouseValue[][] = [];
    const recorded: WarehouseValue[][] = [];
    const sql = async (
      strings: TemplateStringsArray,
      ...params: WarehouseValue[]
    ) => {
      const statement = strings.join("?");
      if (statement.includes('INSERT INTO "seo-writer".tool_calls'))
        reservations.push(params);
      if (statement.includes('INSERT INTO "seo-writer".tool_cache'))
        cache.push(params);
      if (statement.includes('UPDATE "seo-writer".tool_calls')) {
        recorded.push(params);
        return [{ id: "fixture" }];
      }
      return [];
    };
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing step context");
    const contextKey = Symbol.for("graphed.workflow.context");
    const previousContext = Reflect.get(globalThis, contextKey);
    try {
      const call = async () => {
        expect(reservations).toEqual([
          ["workflow:project:fixture", "project", "workflow", serpTool, 1150],
        ]);
        if (oversized)
          throw {
            name: "ToolResultTooLargeError",
            run: "trn_fixture",
            billedMicros: 1_234_567,
          };
        if (fails)
          throw Object.assign(new Error("Provider rejected the request"), {
            run: "trn_fixture",
          });
        return { output: organicSerp, run: "trn_fixture", billedMicros: null };
      };
      const context = {
        sql,
        settings: { dailyCreditLimit: 10 },
        tools: { call },
      };
      Reflect.set(
        globalThis,
        contextKey,
        (callback: (value: typeof context) => ReturnType<AppSql>) =>
          callback(context),
      );
      const result = await storage.run(
        { workflowMetadata: { workflowRunId: "workflow" } },
        () =>
          cachedToolCall({
            projectId: "project",
            key: "fixture",
            tool: serpTool,
            input: { query: "fixture", depth: 10 },
            micros: 1150,
            ttlDays: 1,
          }),
      );
      expect(result.status).toBe(fails ? "error" : "ok");
      if (oversized)
        expect(result).toEqual({
          status: "error",
          error: `The ${serpTool} result was too large to deliver (run trn_fixture, billed 123.46 credits). Request fewer rows and retry.`,
        });
      expect(cache).toHaveLength(fails ? 0 : 1);
      expect(recorded).toEqual([
        [
          fails ? "failed" : "completed",
          oversized ? 1_234_567 : 1150,
          "trn_fixture",
          !oversized,
          "workflow:project:fixture",
        ],
      ]);
    } finally {
      Reflect.set(globalThis, contextKey, previousContext);
    }
  },
);
