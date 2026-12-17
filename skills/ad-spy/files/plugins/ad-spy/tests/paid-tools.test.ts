import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AppSql,
  AppTools,
  StepContext,
  WarehouseValue,
} from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { checkStructuralSchema } from "./reply-schema.js";
import {
  cellTagsSchema,
  mapCells,
  tagBatchSchema,
  matrixSchema,
  tagAds,
  type TaggedAd,
} from "../analysis.js";
import { profileSchema } from "../research.js";
import { toolIds } from "../sources.js";
import { failRun } from "../workflows/run-storage.js";
import { brandSchema } from "../workflows/setup.js";
import { askModel, modelRequest, paidReader } from "../workflows/paid-tools.js";

it.each(["complete", "partial", "invalid", "missing-json"] as const)(
  "repairs only the failed tag rows once and settles a %s reply",
  async (repairKind) => {
    const missingJson = repairKind === "missing-json";
    const validRepair = repairKind !== "invalid" && !missingJson;
    const truncated = '[["ad-1"';
    const complete = JSON.stringify(
      ["product demo", "static product", "other"].map(
        (creativeStyle, index) => ({
          index,
          creativeStyle,
          hook: null,
          hookType: "other",
          angle: null,
          offer: null,
          audience: null,
          emotions: [],
          painPoints: [],
          benefits: [],
          tags: [],
        }),
      ),
    );
    const malformed = JSON.stringify([
      [0, "Watch this", "other", null, null, "video", null, [], [], [], []],
      [1, null, "other", null, null, "image", null, [], [], [], []],
      [2, null, "other", null, null, "other", null, [], [], []],
    ]);
    const rows = z.array(z.json()).parse(JSON.parse(complete));
    const repaired =
      repairKind === "partial"
        ? JSON.stringify([rows[0], rows[0], { index: 11 }, null])
        : validRepair
          ? complete
          : malformed;
    let cached: string | null = JSON.stringify({
      text: truncated,
      model: "fixture",
    });
    const reservations = new Set<string>();
    const settlements: WarehouseValue[][] = [];
    const db = drizzle(async (query, params) => {
      if (query.startsWith('select "result"') && cached !== null)
        return { rows: [[cached]] };
      if (query.startsWith('delete from "ad-spy"."tool_cache"')) cached = null;
      if (
        query.startsWith('select "id"') &&
        reservations.has(z.string().parse(params[0]))
      )
        return { rows: [[params[0]]] };
      if (query.startsWith('insert into "ad-spy"."tool_calls"'))
        reservations.add(z.string().parse(params[0]));
      if (query.startsWith('update "ad-spy"."tool_calls"')) {
        settlements.push(z.array(z.json()).parse(params).slice(0, 4));
        return { rows: [[params[4]]] };
      }
      if (query.startsWith('insert into "ad-spy"."tool_cache"'))
        cached = z.string().parse(params[3]);
      return { rows: [] };
    });
    const sql: AppSql = async () => [];
    const llm = vi
      .fn<AppTools["llm"]>()
      .mockResolvedValueOnce({
        text: "raw output",
        json: missingJson ? rows.slice(0, 1) : z.json().parse(JSON.parse(malformed)),
        model: "fixture",
        run: "trn_malformed",
        billedMicros: 250,
      })
      .mockResolvedValueOnce({
        text: missingJson ? complete : "raw output",
        ...(missingJson ? {} : { json: z.json().parse(JSON.parse(repaired)) }),
        model: "fixture",
        run: "trn_complete",
        billedMicros: 300,
      });
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing workflow step storage");
    const contextKey = Symbol.for("graphed.workflow.context");
    const previousContext = Reflect.get(globalThis, contextKey);
    const ads = [0, 1, 2].map((index) => ({
      id: String(index),
      ad: {
        headline: "Desk notebooks",
        copy: null,
        cta: null,
        landingUrl: null,
        mediaType: "image",
        transcript: null,
      },
    }));
    const stored: TaggedAd[][] = [];
    const call = (runId: string) =>
      storage.run({ workflowMetadata: { workflowRunId: runId } }, () =>
        tagAds(ads, askModel("ad-tags", 100), async (batch) => {
          stored.push(batch);
        }),
      );
    try {
      Reflect.set(
        globalThis,
        contextKey,
        (
          callback: (
            ctx: Pick<StepContext, "db" | "sql"> & {
              tools: { llm: typeof llm };
            },
          ) => Promise<object>,
        ) => callback({ db, sql, tools: { llm } }),
      );
      if (missingJson) {
        await expect(call("first")).rejects.toThrow(
          "This Graphed platform does not support reply schemas yet, so ad research cannot run. Ask for the platform update, then retry.",
        );
        expect(llm).toHaveBeenCalledTimes(2);
        expect(stored).toEqual([]);
        return;
      }
      const result = await call("first");
      if (validRepair) {
        expect(result.tagged.map(({ tags }) => tags.creativeStyle)).toEqual(
          repairKind === "partial"
            ? ["product demo"]
            : ["product demo", "static product", "other"],
        );
        if (repairKind === "partial")
          expect(result.warnings.join(" ")).toMatch(/out of range/);
        expect(stored).toEqual([result.tagged]);
        expect(cached).toBe(JSON.stringify({ json: JSON.parse(repaired) }));
      } else {
        expect(result.tagged).toEqual([]);
        expect(result.untagged.map(({ id }) => id)).toEqual(["0", "1", "2"]);
        expect(stored).toEqual([]);
        expect(cached).toBeNull();
      }
      expect(llm).toHaveBeenCalledTimes(2);
      const [first, repair] = llm.mock.calls.map(([input]) => input);
      expect(JSON.stringify(first?.messages)).toContain("static product");
      expect(checkStructuralSchema(first?.schema)).toEqual(
        checkStructuralSchema(repair?.schema),
      );
      expect(JSON.stringify(repair?.messages)).toContain(
        "row missing from the response",
      );
      expect(repair?.idempotencyKey).toBe(first?.idempotencyKey + ":rows");
      expect(settlements).toEqual([
        ["trn_malformed", 250, false, "failed"],
        ["trn_complete", 300, false, validRepair ? "completed" : "failed"],
      ]);
    } finally {
      Reflect.set(globalThis, contextKey, previousContext);
    }
  },
);

const matrix = {
  personas: ["Buyer"],
  needs: [["pain", "Cost"]],
} satisfies z.output<typeof matrixSchema>;
it.each([
  ["brand", "brand", brandSchema],
  ["gaps", "profile", profileSchema],
  ["gaps", "matrix", matrixSchema],
  ["gaps", "map-ads:0", cellTagsSchema(matrix, 5)],
  ["ad-tags", "tag:0", tagBatchSchema(5)],
] as const)(
  "sends a structural schema under 16 KiB for %s %s",
  (kind, key, schema) => {
    const output = checkStructuralSchema(
      modelRequest(kind, key, "Instructions", null, schema).schema,
    );
    if (key === "profile")
      expect(output.properties).toMatchObject({
        product: { anyOf: [{ type: "string" }, { type: "null" }] },
        alternatives: { anyOf: [{ type: "array" }, { type: "null" }] },
        exaQuery: { anyOf: [{ type: "string" }, { type: "null" }] },
      });
  },
);

it.each([
  "valid",
  "null-free profile",
  "mixed",
  "tool-too-large",
  "llm-too-large",
  "missing-json",
] as const)(
  "handles %s structured paid results",
  async (scenario) => {
    const payments: WarehouseValue[][] = [];
    const db = drizzle(async (statement, params) => {
      if (statement.startsWith('update "ad-spy"."tool_calls"')) {
        payments.push(z.array(z.json()).parse(params).slice(0, 4));
        return { rows: [["paid"]] };
      }
      return { rows: [] };
    });
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing workflow step storage");
    const sql: AppSql = async () => [];
    const receipt = { run: "trn_oversize", billedMicros: 1_250_000 };
    const profile = {
      category: "Stationery",
      product: "Notebook",
      alternatives: ["Loose paper"],
      exaQuery: "Best notebooks for meetings",
      personas: ["Office workers"],
      redditQueries: ["Meeting notes"],
      youtubeQueries: ["Notebook reviews"],
    };
    const llm = vi.fn<AppTools["llm"]>();
    if (scenario === "llm-too-large")
      llm.mockRejectedValue(
        Object.assign(new Error("Result too large"), receipt),
      );
    else
      llm.mockResolvedValue({
        text:
          scenario === "missing-json" ? "[[0,0,0,1]]" : "garbage presentation text",
        ...(scenario === "missing-json"
          ? {}
          : {
              json:
                scenario === "mixed"
                  ? [{ item: 0, persona: 0, need: 0, weight: 1 }, { item: 6, persona: 0, need: 0, weight: 1 }]
                  : scenario === "null-free profile"
                    ? profile
                    : [{ item: 0, persona: 0, need: 0, weight: 1 }],
            }),
        model: "fixture",
        run: "trn_json",
        billedMicros: 100,
      });
    const call = vi
      .fn<AppTools["call"]>()
      .mockRejectedValue({ name: "ToolResultTooLargeError", ...receipt });
    const stepTools = { call, llm };
    const serializedError = Object.assign(new Error("Result too large"), {
      name: "ToolResultTooLargeError",
    });
    const overrides = {
      context: (
        callback: (
          ctx: Pick<StepContext, "db" | "sql"> & { tools: typeof stepTools },
        ) => Promise<object>,
      ) => callback({ db, sql, tools: stepTools }),
      llm:
        scenario === "llm-too-large"
          ? vi.fn<AppTools["llm"]>().mockRejectedValue(serializedError)
          : llm,
      tools: vi.fn<AppTools["call"]>().mockRejectedValue(serializedError),
    };
    const globals = Object.entries(overrides).map(([name, value]) => ({
      key: Symbol.for(`graphed.workflow.${name}`),
      value,
    }));
    const previous = globals.map(({ key }) => Reflect.get(globalThis, key));
    const warnings: string[] = [];
    try {
      for (const { key, value } of globals) Reflect.set(globalThis, key, value);
      const result = storage.run(
        { workflowMetadata: { workflowRunId: "paid" } },
        () =>
          scenario === "tool-too-large"
            ? paidReader("listing", 100)(toolIds.meta, { pageId: "123" })
            : scenario === "null-free profile"
              ? askModel("gaps", 100)("profile", "Draft a profile", null, profileSchema)
              : mapCells("ads", ["ad"], matrix, askModel("gaps", 100), warnings),
      );
      if (scenario === "missing-json") {
        await expect(result).rejects.toThrow(
          "This Graphed platform does not support reply schemas yet, so ad research cannot run. Ask for the platform update, then retry.",
        );
        expect(llm).toHaveBeenCalledTimes(1);
        expect(payments).toEqual([["trn_json", 100, false, "failed"]]);
      } else if (scenario === "tool-too-large" || scenario === "llm-too-large") {
        await expect(result).rejects.toThrow(
          "run trn_oversize, billed 125 credits",
        );
        expect(payments).toEqual([
          ["trn_oversize", 1_250_000, false, "failed"],
        ]);
      } else if (scenario === "null-free profile") {
        await expect(result).resolves.toEqual(profile);
        expect(llm).toHaveBeenCalledTimes(1);
        expect(payments).toEqual([["trn_json", 100, false, "completed"]]);
      } else {
        await expect(result).resolves.toEqual([
          { index: 0, persona: 0, need: 0, weight: 1 },
        ]);
        expect(warnings).toEqual(
          scenario === "mixed"
            ? ["map-ads:0 dropped 1 items (1 out of range)."]
            : [],
        );
        expect(llm).toHaveBeenCalledTimes(1);
      }
    } finally {
      globals.forEach(({ key }, index) =>
        Reflect.set(globalThis, key, previous[index]),
      );
    }
  },
);

it.each(["ready", "request rejected", "status oversized"] as const)(
  "reconciles the reserved estimate for a %s tool run",
  async (scenario) => {
    const fails = scenario === "request rejected";
    const reservations: WarehouseValue[][] = [];
    const cache: WarehouseValue[][] = [];
    const payments: WarehouseValue[][] = [];
    const reconciliation: { statement: string; params: WarehouseValue[] }[] =
      [];
    const db = drizzle(async (statement, params) => {
      if (statement.startsWith('insert into "ad-spy"."tool_calls"'))
        reservations.push(z.array(z.json()).parse(params));
      if (statement.startsWith('insert into "ad-spy"."tool_cache"'))
        cache.push(z.array(z.json()).parse(params));
      if (
        statement.startsWith("select count(*)::int") &&
        statement.includes('"reconciled_at" is null')
      )
        return { rows: [[2]] };
      if (statement.startsWith('select "id", "tool_run_id"'))
        return {
          rows: [
            ["pull:listing:0", "trn_listing"],
            ["pull:listing:1", "trn_pending"],
            ["pull:listing:2", null],
          ],
        };
      if (statement.startsWith('update "ad-spy"."tool_calls"')) {
        payments.push(z.array(z.json()).parse(params).slice(0, 4));
        if (params[0] === 2400)
          reconciliation.push({
            statement,
            params: z.array(z.json()).parse(params),
          });
        return { rows: [["pull:listing:0"]] };
      }
      return { rows: [] };
    });
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing workflow step storage");
    const contextKey = Symbol.for("graphed.workflow.context");
    const previousContext = Reflect.get(globalThis, contextKey);
    const sql: AppSql = async () => [];
    const tools = {
      call: vi.fn(async () => {
        expect(reservations[0]).toContain(2162);
        if (fails)
          throw Object.assign(new Error("Tool result is too large"), {
            run: "trn_listing",
          });
        return {
          output: { results: [] },
          run: "trn_listing",
          billedMicros: null,
        };
      }),
      run: vi.fn((id: string) => ({
        status: async () => {
          if (id === "trn_listing" && scenario === "status oversized")
            throw {
              name: "ToolResultTooLargeError",
              run: id,
              billedMicros: 2400,
            };
          return {
            status: "ready",
            billedMicros: id === "trn_listing" ? 2400 : null,
          };
        },
      })),
    };
    const log = { info: vi.fn(), warn: vi.fn() };
    try {
      Reflect.set(
        globalThis,
        contextKey,
        (
          callback: (ctx: {
            db: StepContext["db"];
            sql: AppSql;
            tools: typeof tools;
            log: typeof log;
          }) => Promise<object>,
        ) => callback({ db, sql, tools, log }),
      );
      const reading = storage.run(
        { workflowMetadata: { workflowRunId: "pull" } },
        () => paidReader("listing", 100)(toolIds.meta, { pageId: "123" }),
      );
      if (fails)
        await expect(reading).rejects.toThrow("Tool result is too large");
      else await expect(reading).resolves.toEqual({ results: [] });
      expect(cache).toHaveLength(fails ? 0 : 1);
      expect(payments).toEqual([
        ["trn_listing", 2162, true, fails ? "failed" : "completed"],
      ]);
      await expect(
        storage.run({ workflowMetadata: { workflowRunId: "pull" } }, () =>
          failRun(new Error("Listing failed after the scrape")),
        ),
      ).rejects.toThrow("Listing failed after the scrape");
      expect(tools.run).toHaveBeenCalledWith("trn_listing");
      expect(payments[1]?.slice(0, 2)).toEqual([2400, false]);
      expect(reconciliation).toEqual([
        {
          statement: expect.stringContaining('"reconciled_at" ='),
          params: [
            2400,
            false,
            expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
            "pull:listing:0",
            true,
          ],
        },
      ]);
      expect(log.info.mock.calls).toEqual([
        [
          "Tool billing reconciliation",
          { checked: 3, settled: 1, pending: 2, billedAtCall: 2 },
        ],
      ]);
    } finally {
      Reflect.set(globalThis, contextKey, previousContext);
    }
  },
);
