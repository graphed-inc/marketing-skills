import { AsyncLocalStorage } from "node:async_hooks";
import type { AppSql, WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { draftSetup } from "../workflows/setup-draft.js";
import { cachedToolCall } from "../workflows/paid-tools.js";

it.each([
  ["success", false],
  ["start failure", true],
  ["oversized result", true],
] as const)(
  "records spend for %s while billing is pending",
  async (scenario, fails) => {
    const recorded: WarehouseValue[][] = [];
    const events: string[] = [];
    const sql = async (
      strings: TemplateStringsArray,
      ...params: WarehouseValue[]
    ) => {
      const statement = strings.join("?");
      if (statement.includes("INSERT INTO tool_calls")) {
        events.push("record");
        recorded.push(params);
        return [{ tool_run_id: "trn_fixture" }];
      }
      if (
        statement.includes("UPDATE tool_calls") &&
        scenario === "oversized result"
      ) {
        events.push("settle");
        expect(params).toEqual([1_250_000, false, "trn_fixture"]);
      }
      if (statement.includes("INSERT INTO tool_cache")) events.push("cache");
      return [];
    };
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing step context");
    const contextKey = Symbol.for("graphed.workflow.context");
    const toolsKey = Symbol.for("graphed.workflow.tools");
    const previousContext = Reflect.get(globalThis, contextKey);
    const previousTools = Reflect.get(globalThis, toolsKey);
    try {
      const run = "trn_fixture";
      const failure = Object.assign(new Error("Tool result is too large"), {
        toolRunId: run,
      });
      const keys: (string | undefined)[] = [];
      const start = async (
        _tool: string,
        _input: WarehouseValue,
        options?: { idempotencyKey?: string },
      ) => {
        keys.push(options?.idempotencyKey);
        if (scenario === "start failure") throw failure;
        return { run };
      };
      const status = async () => {
        events.push("read");
        if (scenario === "oversized result")
          throw {
            name: "ToolResultTooLargeError",
            run,
            billedMicros: 1_250_000,
          };
        return {
          status: "ready" as const,
          run,
          output: {},
          billedMicros: null,
        };
      };
      Reflect.set(
        globalThis,
        contextKey,
        (
          callback: (context: {
            sql: typeof sql;
            tools: {
              call: { start: typeof start };
              run: () => { status: typeof status };
            };
          }) => ReturnType<AppSql>,
        ) =>
          callback({
            sql,
            tools: { call: { start }, run: () => ({ status }) },
          }),
      );
      Reflect.set(globalThis, toolsKey, async () => {
        if (fails) throw failure;
        return { output: {}, run, billedMicros: null };
      });
      const action = storage.run(
        {
          workflowMetadata: { workflowRunId: "workflow" },
          stepMetadata: { stepId: "step_1" },
        },
        () => cachedToolCall("project", "serper:search", { q: "fixture" }),
      );
      if (scenario === "oversized result")
        await expect(action).rejects.toMatchObject({
          message: expect.stringContaining(
            "run trn_fixture, billed 125 credits",
          ),
        });
      else if (fails) await expect(action).rejects.toThrow(failure.message);
      else await action;
      expect(recorded).toEqual([
        ["trn_fixture", "workflow", "project", "serper:search", 1150, true],
      ]);
      // A retried start step reuses the same key, so the run is not billed twice.
      expect(keys).toEqual(["seo-research:workflow:step_1"]);
      expect(events).toEqual(
        scenario === "start failure"
          ? ["record"]
          : scenario === "oversized result"
            ? ["record", "read", "settle"]
            : ["record", "read", "cache"],
      );
    } finally {
      Reflect.set(globalThis, contextKey, previousContext);
      Reflect.set(globalThis, toolsKey, previousTools);
    }
  },
);

it("reports and records an oversized setup model result", async () => {
  const billed: WarehouseValue[][] = [];
  const saved: WarehouseValue[][] = [];
  const sql = async (
    strings: TemplateStringsArray,
    ...params: WarehouseValue[]
  ) => {
    const statement = strings.join("?");
    if (statement.includes("INSERT INTO tool_calls")) billed.push(params);
    if (statement.includes("'{result}'") || statement.includes("'result'"))
      saved.push(params);
    return statement.includes("UPDATE setup") ? [{ id: "install" }] : [];
  };
  const context = {
    sql,
    progress: async () => {},
    tools: {
      llm: async () => {
        throw Object.assign(new Error("Delivery limit"), {
          name: "ToolResultTooLargeError",
          run: "trn_setup",
          billedMicros: 1_250_000,
        });
      },
      fetch: {
        public: async () => ({
          status: 200,
          body: "<p>Potting soil</p>",
          headers: { "content-type": "text/html" },
        }),
      },
    },
  };
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const contextKey = Symbol.for("graphed.workflow.context");
  const llmKey = Symbol.for("graphed.workflow.llm");
  const previousContext = Reflect.get(globalThis, contextKey);
  const previousLlm = Reflect.get(globalThis, llmKey);
  try {
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (value: typeof context) => Promise<object>) =>
        callback(context),
    );
    Reflect.set(globalThis, llmKey, async () => {
      const error = new Error("Delivery limit");
      error.name = "ToolResultTooLargeError";
      throw error;
    });
    const result = await storage.run(
      { workflowMetadata: { workflowRunId: "workflow" } },
      () =>
        draftSetup({
          domain: "example.com",
          attempt: "attempt",
          confirmed: true,
        }),
    );
    expect(result.warning).toContain("run trn_setup, billed 125 credits");
    // Other members read the draft from the setup row.
    expect(saved).toEqual([[JSON.stringify(result), "workflow"]]);
    expect(billed).toEqual([
      ["trn_setup", "workflow", "default", 1_250_000, false],
    ]);
  } finally {
    Reflect.set(globalThis, contextKey, previousContext);
    Reflect.set(globalThis, llmKey, previousLlm);
  }
});
