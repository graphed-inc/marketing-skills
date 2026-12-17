import { AsyncLocalStorage } from "node:async_hooks";
import type { WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { refreshList } from "../workflows/list-research.js";
import { settings } from "../inputs.js";

it("saves the paid batch before a later failure and only starts the failed batch on retry", async () => {
  const keywords = Array.from(
    { length: 166 },
    (_, index) => `term ${String(index).padStart(3, "0")}`,
  );
  const first = keywords.slice(0, 100);
  const last = keywords.slice(100);
  const saved = new Map<string, WarehouseRow>();
  const cache = new Map<WarehouseValue, WarehouseValue>();
  const requests: string[][] = [];
  const cacheHits: WarehouseValue[] = [];
  let savedBeforeFailure = 0;
  let failEveryBatch = false;
  const statuses = new Map<string, string[]>();
  const reports: WarehouseValue[] = [];
  const progressUpdates: WarehouseValue[] = [];
  const sql = async (
    strings: TemplateStringsArray,
    ...params: WarehouseValue[]
  ) => {
    const statement = strings.join("?");
    if (statement.includes('FROM "seo-research".keyword_lists'))
      return [
        {
          id: "list",
          name: "List",
          competitors: "[]",
          keywordCount: keywords.length,
        },
      ];
    if (statement.includes('FROM "seo-research".list_keywords'))
      return keywords.map((keyword) => ({
        keyword,
        metrics: JSON.stringify(saved.get(keyword) ?? {}),
        addedAt: "2026-12-13",
      }));
    if (statement.includes("SELECT id FROM keyword_lists"))
      return [{ id: "list" }];
    if (statement.includes("FROM tool_cache")) {
      const cached = cache.get(params[1]);
      if (cached === undefined) return [];
      cacheHits.push(params[1]);
      return [{ output: cached }];
    }
    if (statement.includes("INSERT INTO tool_cache"))
      cache.set(params[1], params[3]);
    if (statement.includes("UPDATE list_keywords")) {
      const rows: (WarehouseRow & { keyword: string })[] = JSON.parse(
        String(params[0]),
      );
      return rows.map(({ keyword, ...metrics }) => {
        saved.set(keyword, metrics);
        return { keyword };
      });
    }
    if (statement.includes("INSERT INTO reports"))
      reports.push(JSON.parse(String(params[4])));
    return [];
  };
  const context = {
    sql,
    settings: settings.parse({ domain: "example.com" }),
    progress: async (update: WarehouseValue) => {
      progressUpdates.push(update);
    },
    tools: {
      call: {
        start: async (_tool: string, input: WarehouseRow) => {
          const batch = Array.isArray(input.keywords)
            ? input.keywords.map(String)
            : [];
          requests.push(batch);
          const run = `trn_${requests.length}`;
          statuses.set(run, batch);
          return { run };
        },
      },
      run: (run: string) => ({
        status: async () => {
          if (run === "trn_2") savedBeforeFailure = saved.size;
          if (run === "trn_2" || failEveryBatch)
            return {
              status: "failed",
              run,
              error: "Provider result is no longer available",
              billedMicros: 0,
            };
          return {
            status: "ready",
            run,
            billedMicros: 26_910,
            output: {
              tasks: [
                {
                  status_code: 20000,
                  result: [
                    {
                      items: statuses.get(run)?.map((keyword, index) => ({
                        keyword,
                        keyword_info: { search_volume: index + 1 },
                      })),
                    },
                  ],
                },
              ],
            },
          };
        },
      }),
    },
  };
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const contextKey = Symbol.for("graphed.workflow.context");
  const progressKey = Symbol.for("graphed.workflow.progress");
  const previous = Reflect.get(globalThis, contextKey);
  const previousProgress = Reflect.get(globalThis, progressKey);
  try {
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (value: typeof context) => Promise<object>) =>
        callback(context),
    );
    Reflect.set(globalThis, progressKey, context.progress);
    const refresh = (workflowRunId: string) =>
      storage.run(
        {
          workflowMetadata: { workflowRunId },
          stepMetadata: { stepId: "step" },
        },
        () => refreshList({ projectId: "default", listId: "list" }),
      );
    const outcome = await refresh("first").catch((error: Error) => error);
    expect(requests).toEqual([first, last]);
    expect(
      saved.size,
      outcome instanceof Error ? outcome.message : undefined,
    ).toBe(100);
    expect([...saved.keys()]).toEqual(first);
    expect(savedBeforeFailure).toBe(100);
    expect(outcome).toMatchObject({
      refreshed: 100,
      failed: 66,
      skipped: 0,
      warnings: [
        { keywords: last, message: "Provider result is no longer available" },
      ],
    });
    expect(reports).toEqual([outcome]);
    expect(progressUpdates.at(-1)).toMatchObject({
      refreshed: 100,
      failed: 66,
    });
    expect(await refresh("retry")).toMatchObject({
      refreshed: 166,
      failed: 0,
      warnings: [],
    });
    expect(requests).toEqual([first, last, last]);
    expect(cacheHits).toHaveLength(1);
    expect(saved).toHaveProperty("size", 166);

    cache.clear();
    failEveryBatch = true;
    await expect(refresh("all-failed")).rejects.toThrow("166 keywords couldn’t be refreshed");
    expect(reports.at(-1)).toMatchObject({
      refreshed: 0,
      failed: 166,
      warnings: [{ keywords: first }, { keywords: last }],
    });
    expect(saved).toHaveProperty("size", 166);
  } finally {
    Reflect.set(globalThis, contextKey, previous);
    Reflect.set(globalThis, progressKey, previousProgress);
  }
});
