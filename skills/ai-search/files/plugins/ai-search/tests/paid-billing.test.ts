import { AsyncLocalStorage } from "node:async_hooks";
import type { AppSql, WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { cachedToolCall } from "../workflows/paid-tools.js";

it.each([false, true])(
  "records the estimate and run ID (provider rejects: %s)",
  async (fails) => {
    const reservations: WarehouseValue[][] = [];
    const cache: WarehouseValue[][] = [];
    const recorded: WarehouseValue[][] = [];
    const sql = async (
      strings: TemplateStringsArray,
      ...params: WarehouseValue[]
    ) => {
      const statement = strings.join("?");
      if (statement.includes('FROM "ai-search".projects')) {
        return [
          {
            id: "project",
            config: JSON.stringify({
              domain: "example.com",
              location: 2840,
              language: "en",
              brand: "Brand",
              competitors: [],
            }),
          },
        ];
      }
      if (statement.includes('INSERT INTO "ai-search".tool_calls'))
        reservations.push(params);
      if (statement.includes('INSERT INTO "ai-search".tool_cache'))
        cache.push(params);
      if (statement.includes('UPDATE "ai-search".tool_calls')) {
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
    const toolsKey = Symbol.for("graphed.workflow.tools");
    const previousContext = Reflect.get(globalThis, contextKey);
    const previousTools = Reflect.get(globalThis, toolsKey);
    try {
      const call = async () => {
        expect(reservations).toEqual([
          [
            "workflow:project:fixture",
            "project",
            "workflow",
            "serper:search",
            1150,
          ],
        ]);
        if (fails)
          throw {
            name: "ToolResultTooLargeError",
            run: "trn_fixture",
            billedMicros: 1_250_000,
          };
        return { output: {}, run: "trn_fixture", billedMicros: null };
      };
      Reflect.set(
        globalThis,
        contextKey,
        (
          callback: (context: {
            sql: typeof sql;
            tools: { call: typeof call };
            settings: { dailyCreditLimit: number };
          }) => ReturnType<AppSql>,
        ) =>
          callback({
            sql,
            tools: { call },
            settings: { dailyCreditLimit: 10 },
          }),
      );
      Reflect.set(globalThis, toolsKey, async () => {
        if (fails) {
          const error = new Error("Tool result exceeded the size limit");
          error.name = "ToolResultTooLargeError";
          throw error;
        }
        return call();
      });
      const result = await storage.run(
        { workflowMetadata: { workflowRunId: "workflow" } },
        () =>
          cachedToolCall({
            projectId: "project",
            key: "fixture",
            tool: "serper:search",
            input: { q: "fixture" },
            micros: 1150,
            ttlDays: 1,
          }),
      );
      expect(result.status).toBe(fails ? "error" : "ok");
      if (fails)
        expect(result).toMatchObject({
          error: expect.stringContaining(
            "run trn_fixture, billed 125 credits",
          ),
        });
      expect(cache).toHaveLength(fails ? 0 : 1);
      expect(recorded).toEqual([
        [
          fails ? "failed" : "completed",
          fails ? 1_250_000 : 1150,
          "trn_fixture",
          !fails,
          "workflow:project:fixture",
        ],
      ]);
    } finally {
      Reflect.set(globalThis, contextKey, previousContext);
      Reflect.set(globalThis, toolsKey, previousTools);
    }
  },
);

it.each([
  { missingJson: false, name: "filters suggestions below the requested volume inside the bounded vendor request" },
  { missingJson: true, name: "fails on a text-only keyword plan without repairing it" },
])("$name", async ({ missingJson }) => {
  const { keywordPrompts } = await import("../workflows/keyword-prompts.js");
  const sql = async (strings: TemplateStringsArray) =>
    strings.join("?").includes('FROM "ai-search".projects')
      ? [
          {
            id: "project",
            config: JSON.stringify({
              domain: "example.com",
              location: 2840,
              language: "en",
              brand: "Brand",
              competitors: [],
              dailyCreditLimit: 10,
            }),
          },
        ]
      : [];
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const calls: WarehouseValue[] = [];
  const context = {
    sql,
    tools: {
      llm: vi.fn(async () => ({
        text: '{"seeds":["reporting"],"combos":[]}',
        ...(missingJson ? {} : { json: { seeds: ["reporting"], combos: [] } }),
        model: "fixture",
        run: "trn_plan",
        billedMicros: 10,
      })),
      call: async (_tool: string, input: WarehouseValue) => {
        calls.push(input);
        return {
          output: { tasks: [{ status_code: 20000, result: [{ items: [] }] }] },
          run: "trn_suggestions",
          billedMicros: 10,
        };
      },
    },
  };
  const bindings = [
    [
      "context",
      (callback: (value: typeof context) => Promise<object>) =>
        callback(context),
    ],
    ["progress", async () => {}],
  ] as const;
  const previous = bindings.map(([key]) =>
    Reflect.get(globalThis, Symbol.for(`graphed.workflow.${key}`)),
  );
  try {
    for (const [key, callback] of bindings)
      Reflect.set(globalThis, Symbol.for(`graphed.workflow.${key}`), callback);
    const result = storage.run({ workflowMetadata: { workflowRunId: "workflow" } }, () =>
      keywordPrompts({
        projectId: "project",
        seeds: [],
        minVolume: 50,
        count: 10,
        confirmed: true,
        add: false,
      }),
    );
    if (missingJson) {
      await expect(result).rejects.toThrow(
        "This Graphed platform does not support reply schemas yet, so AI Search model analysis cannot run. Ask for the platform update, then retry.",
      );
      expect(context.tools.llm).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(0);
      return;
    }
    await result;
    expect(calls).toHaveLength(2);
    for (const input of calls)
      expect(input).toMatchObject({
        offset: 0,
        limit: 20,
        filters: [["keyword_info.search_volume", ">=", 50]],
        include_serp_info: false,
      });
  } finally {
    for (const [index, [key]] of bindings.entries())
      Reflect.set(
        globalThis,
        Symbol.for(`graphed.workflow.${key}`),
        previous[index],
      );
  }
});
