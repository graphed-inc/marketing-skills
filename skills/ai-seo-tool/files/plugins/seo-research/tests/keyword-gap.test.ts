import { AsyncLocalStorage } from "node:async_hooks";
import type { WarehouseRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import action from "../actions/keyword-gap.js";
import { gapInput, settings } from "../inputs.js";
import { collectKeywordGap } from "../workflows/keyword-gap.js";

const rankedTool = "dataforseo:labs.ranked_keywords.live";
const own = "example.test";
const rival = "rival.test";
const other = "other.test";
const market = { locationCode: 2840, languageCode: "en" };

function result(...keywords: { keyword: string; volume: number }[]) {
  return {
    tasks: [
      {
        result: [
          {
            total_count: keywords.length,
            items: keywords.map(({ keyword, volume }) => ({
              keyword_data: {
                keyword,
                keyword_info: { search_volume: volume },
              },
              ranked_serp_element: { serp_item: { rank_group: 3 } },
            })),
          },
        ],
      },
    ],
  };
}

async function withGapFixture(
  run: (calls: WarehouseRow[]) => Promise<void>,
  cachedPage: WarehouseRow = {},
) {
  const calls: WarehouseRow[] = [];
  const config = settings.parse({ domain: own, competitors: [rival, other] });
  const start = async (tool: string, input: WarehouseRow) => {
    expect(tool).toBe(rankedTool);
    calls.push(input);
    return { run: String(input.target) };
  };
  const tools = {
    call: { start },
    run: () => ({
      status: async () => ({
        status: "ready",
        run: "fixture",
        billedMicros: 1,
        output: result({ keyword: "energy bar", volume: 100 }),
      }),
    }),
  };
  const sql = async (strings: TemplateStringsArray) => {
    const statement = strings.join("?");
    if (
      statement.includes("input::text") &&
      statement.includes("FROM tool_cache")
    )
      return Object.keys(cachedPage).length ? [cachedPage] : [];
    return [];
  };
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const context = Symbol.for("graphed.workflow.context");
  const progress = Symbol.for("graphed.workflow.progress");
  const previousContext = Reflect.get(globalThis, context);
  const previousProgress = Reflect.get(globalThis, progress);
  try {
    Reflect.set(
      globalThis,
      context,
      (
        callback: (ctx: {
          sql: typeof sql;
          settings: typeof config;
          tools: typeof tools;
        }) => Promise<WarehouseRow[]>,
      ) => callback({ sql, settings: config, tools }),
    );
    Reflect.set(globalThis, progress, async () => {});
    await storage.run(
      {
        workflowMetadata: { workflowRunId: "fixture" },
        stepMetadata: { stepId: "fixture" },
      },
      () => run(calls),
    );
  } finally {
    Reflect.set(globalThis, context, previousContext);
    Reflect.set(globalThis, progress, previousProgress);
  }
}

it("uses a cached unfiltered site overview for the own domain and filters its rows locally", async () => {
  await withGapFixture(
    async (calls) => {
      const report = await collectKeywordGap(
        gapInput.parse({ competitors: [rival], minVolume: 50 }),
      );
      expect(calls.map(({ target }) => target)).toEqual([rival]);
      expect(report.sampledKeywords).toEqual({ [own]: 1, [rival]: 1 });
      expect(report.shortlist).toEqual([]);
    },
    {
      input: JSON.stringify({
        target: own,
        ...market,
        offset: 0,
        limit: 200,
        order_by: ["keyword_data.keyword_info.search_volume,desc"],
      }),
      output: JSON.stringify(
        result(
          { keyword: "energy bar", volume: 100 },
          { keyword: "pack size", volume: 10 },
        ),
      ),
    },
  );
});

it("rejects an unsaved competitor from the keyword-gap action before starting any tools", async () => {
  expect(action.input.safeParse({ competitors: [] }).success).toBe(false);
  await withGapFixture(async (calls) => {
    const request = action.input.parse({
      competitors: [rival, "outsider.test"],
    });
    await expect(collectKeywordGap(request)).rejects.toThrow(
      "Project settings",
    );
    expect(calls).toEqual([]);
  });
});

it("resumes an incomplete cached sample at the next matching row", async () => {
  const partial = result({ keyword: "energy bar", volume: 100 });
  const page = partial.tasks[0]?.result[0];
  if (!page) throw new Error("Missing ranked keywords fixture");
  page.total_count = 20;
  await withGapFixture(
    async (calls) => {
      await collectKeywordGap(
        gapInput.parse({ competitors: [rival], minVolume: 50 }),
      );
      expect(calls).toHaveLength(2);
      expect(calls.find(({ target }) => target === own)).toMatchObject({
        offset: 1,
      });
    },
    {
      input: JSON.stringify({
        target: own,
        ...market,
        offset: 0,
        limit: 1,
        filters: [["keyword_data.keyword_info.search_volume", ">=", 20]],
        order_by: ["keyword_data.keyword_info.search_volume,desc"],
      }),
      output: JSON.stringify(partial),
    },
  );
});
