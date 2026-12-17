import { AsyncLocalStorage } from "node:async_hooks";
import type { AppSql, AppTools, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { briefRequest, parseBrief } from "../brief.js";
import { settings } from "../inputs.js";
import { cachedLlmCall } from "../workflows/paid-tools.js";

it.each([
  { missingJson: null, validFirst: true, name: "keeps every outline section from a strict first reply" },
  { missingJson: null, name: "evicts old text cache entries and caches a semantically repaired structured brief" },
  { missingJson: "first", name: "fails on a fresh text-only brief without repairing it" },
  { missingJson: "repair", name: "fails on a text-only repair even with a salvageable structured brief" },
])("$name", async ({ missingJson, validFirst }) => {
  const keyword = "repotting houseplants";
  const configured = settings.parse({});
  const { request } = briefRequest({
    keyword,
    language: "en",
    profile: configured.voice,
    pages: [],
    serp: { organic: [], questions: [] },
  });
  const outline = [
    "Choose a pot one size larger than the old one",
    "Check the roots before you lift the plant out",
    "Pick a soil that drains in a minute or two",
    "Set the plant at the same depth in the new pot",
    "Water once, then let the top layer dry",
    "Keep new pots out of strong sun for two weeks",
  ].map((h2) => ({
    h2,
    h3: ["What to look for", "When to stop and wait"],
  }));
  const brief = {
    intent: "Learn how to move a houseplant into a new pot.",
    angle:
      "A kitchen-table method that leaves most of the old soil in place.",
    targetWords: 1600,
    outline,
    questions: [
      "Which month is best for repotting?",
      "Why do leaves droop afterwards?",
    ],
    terms: ["drainage", "root ball", "potting soil", "saucer"],
    titles: ["Repotting Houseplants", "How to Repot a Fern"],
    metaOptions: [
      "Move a houseplant into a new pot without breaking its roots.",
      "Pick a pot, check the roots and water once.",
    ],
    links: {
      outbound: outline.map(({ h2 }, index) => ({
        url: `p${index + 1}`,
        anchor: "Pot size guide",
        section: h2,
      })),
      inbound: [
        { url: "p7", anchor: keyword, section: "Before you start" },
      ],
    },
  };
  const strictReply = {
    ...brief,
    facts: null,
    entities: null,
    outline: outline.map((section) => ({ ...section, points: null })),
  };
  const malformed = missingJson === "repair"
    ? { ...strictReply, questions: [...brief.questions, ...brief.questions] }
    : { ...strictReply, targetWords: 150 };
  const cache = new Map<string, string>();
  const lookups: string[] = [];
  const cacheWrites: string[] = [];
  const settlements: SqlParam[][] = [];
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
    ...values: SqlParam[]
  ) => {
    const query = statement.join("?");
    let rows: SqlRow[] = [];
    if (query.includes("SELECT result::text AS output")) {
      const hash = String(values[1]);
      if (lookups.length === 0)
        cache.set(
          hash,
          JSON.stringify({
            text: "legacy cached model text",
            model: "fixture",
          }),
        );
      lookups.push(hash);
      const output = cache.get(hash);
      if (output !== undefined) rows = [{ output }];
    } else if (query.includes('DELETE FROM "seo-writer".tool_cache')) {
      cache.delete(String(values[1]));
    } else if (query.includes('UPDATE "seo-writer".tool_calls')) {
      settlements.push(values);
      rows = [{ id: "settled" }];
    } else if (query.includes('INSERT INTO "seo-writer".tool_cache')) {
      const output = String(values[2]);
      cache.set(String(values[1]), output);
      cacheWrites.push(output);
    }
    return rows as Row[];
  };
  const llm = vi
    .fn<AppTools["llm"]>()
    .mockResolvedValueOnce({
      text: missingJson === "first" ? JSON.stringify(brief) : "Unusable provider text",
      ...(missingJson === "first" ? {} : { json: validFirst ? strictReply : malformed }),
      model: "fixture",
      run: "trn_short",
      billedMicros: 2996,
    })
    .mockResolvedValueOnce({
      text: missingJson === "repair" ? JSON.stringify(brief) : "Unusable provider text",
      ...(missingJson === "repair" ? {} : { json: strictReply }),
      model: "fixture",
      run: "trn_complete",
      billedMicros: 3200,
    });
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing workflow step storage");
  const contextKey = Symbol.for("graphed.workflow.context");
  const previousContext = Reflect.get(globalThis, contextKey);
  const call = (runId: string) =>
    storage.run({ workflowMetadata: { workflowRunId: runId } }, () =>
      cachedLlmCall(
        {
          projectId: "default",
          key: "brief",
          tool: "llm:writer-brief",
          ttlDays: 1,
        },
        request,
      ),
    );
  try {
    Reflect.set(
      globalThis,
      contextKey,
      (
        callback: (ctx: {
          sql: AppSql;
          settings: typeof configured;
          tools: { llm: typeof llm };
        }) => Promise<object>,
      ) => callback({ sql, settings: configured, tools: { llm } }),
    );
    expect(parseBrief(brief, keyword, []).outline).toHaveLength(6);
    if (missingJson) {
      const result = await call("run-first");
      expect(llm).toHaveBeenCalledTimes(missingJson === "first" ? 1 : 2);
      expect(result).toEqual({
        status: "error",
        error: "This Graphed platform does not support reply schemas yet, so SEO writing cannot run. Ask for the platform update, then retry.",
      });
      expect(cacheWrites).toEqual([]);
      expect(settlements.map((values) => values.slice(0, 3))).toEqual([
        ["failed", 2996, "trn_short"],
        ...(missingJson === "repair" ? [["failed", 3200, "trn_complete"]] : []),
      ]);
      return;
    }
    const expected = {
      status: "ok",
      output: { json: brief, model: "fixture" },
    };
    expect(await call("run-first")).toEqual(expected);
    expect(await call("run-cached")).toEqual(expected);
    expect(llm).toHaveBeenCalledTimes(validFirst ? 1 : 2);
    expect(cacheWrites).toEqual([JSON.stringify(expected.output)]);
    if (validFirst) {
      expect(settlements.map((values) => values.slice(0, 3))).toEqual([
        ["completed", 2996, "trn_short"],
      ]);
      return;
    }
    const [originalHash, repairHash, replayHash] = lookups;
    expect(repairHash).not.toBe(originalHash);
    expect(replayHash).toBe(originalHash);
    const [first, repair] = llm.mock.calls.map(([input]) => input);
    expect(first?.maxTokens).toBe(2048);
    expect(first?.schema).toEqual(request.schema);
    expect(repair?.schema).toEqual(request.schema);
    const feedback = repair?.messages.at(-1)?.content;
    expect(feedback).toContain("targetWords");
    expect(feedback).not.toContain("Unusable provider text");
    expect(repair?.idempotencyKey).toBe(first?.idempotencyKey + ":repair");

    expect(settlements.map((values) => values.slice(0, 3))).toEqual([
      ["failed", 2996, "trn_short"],
      ["completed", 3200, "trn_complete"],
    ]);
  } finally {
    Reflect.set(globalThis, contextKey, previousContext);
  }
});

it("requests one SERP page without fetching asynchronous AI results or pixel geometry", async () => {
  const { serpInput } = await import("../brief.js");
  expect(
    serpInput({ keyword: "repotting houseplants", location: 2840, language: "en" }),
  ).toMatchObject({
    depth: 10,
    load_async_ai_overview: false,
    calculate_rectangles: false,
  });
});
