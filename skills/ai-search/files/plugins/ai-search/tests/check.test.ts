import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AppSql,
  AppTools,
  SqlParam,
  SqlRow,
  StepContext,
  WarehouseValue,
} from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { maxLlmCallsPerRun } from "../budget.js";
import { settings, type AiSearchSettings } from "../inputs.js";
import { defaultProject } from "../projects.js";
import { runCheck } from "../workflows/check.js";
import { cachedLlmCall } from "../workflows/paid-tools.js";

const emptyReading = {
  sentiment: [],
  ordinary: [],
  others: [],
  facts: [],
  recommends: [],
};

it("checks every prompt and engine in batches of ten and reports monotonic progress", async () => {
  const configured = settings.parse({});
  const project = {
    ...defaultProject(configured),
    engines: ["chatgpt", "gemini"],
  };
  const prompts = Array.from({ length: 6 }, (_, index) => ({
    id: `prompt-${index}`,
    text: `Coffee question ${index}?`,
  }));
  const saved: SqlParam[][] = [];
  const overviewWrites: SqlParam[] = [];
  const answerRows: SqlRow[] = [];
  const updates: WarehouseValue[] = [];
  let maxInFlight = 0;
  let inFlight = 0;
  const call = vi.fn<AppTools["call"]>().mockImplementation(async () => {
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    await Promise.resolve();
    inFlight--;
    return {
      run: "tool",
      output: { response: { text: "Coffee answer" } },
      billedMicros: 0,
    };
  });
  const llm = vi.fn<AppTools["llm"]>().mockResolvedValue({
    run: "llm",
    text: "fixture text",
    json: emptyReading,
    model: "fixture",
    billedMicros: 0,
  });
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
    ...values: SqlParam[]
  ) => {
    const query = statement.join("?");
    let rows: SqlRow[] = [];
    if (query.includes('SELECT id, config::text FROM "ai-search".projects'))
      rows = [{ id: project.id, config: JSON.stringify(project) }];
    else if (query.includes('FROM "ai-search".prompts AS prompts'))
      rows = prompts;
    else if (query.includes('INSERT INTO "ai-search".answers')) {
      const [, runId, promptId, engine, promptText, branded, data] = values;
      saved.push([promptId, engine]);
      if (
        typeof data !== "string" ||
        typeof branded !== "boolean" ||
        typeof runId !== "string" ||
        typeof promptId !== "string" ||
        typeof engine !== "string" ||
        typeof promptText !== "string"
      )
        throw new Error("Invalid saved answer");
      answerRows.push({
        runId,
        promptId,
        engine,
        promptText,
        branded,
        capturedAt: "2026-12-12T00:00:00.000000Z",
        data: JSON.stringify({ ...JSON.parse(data), factFlags: 0 }),
      });
    } else if (query.includes('FROM "ai-search".answers')) {
      rows = answerRows
        .filter(
          (row) =>
            row.runId === values[1] && (!values[3] || row.engine === values[3]),
        )
        .sort(
          (a, b) =>
            String(a.engine).localeCompare(String(b.engine)) ||
            String(a.promptId).localeCompare(String(b.promptId)),
        );
    } else if (query.includes('INSERT INTO "ai-search".overview_run_stats')) {
      overviewWrites.push(values[1]);
    }
    return rows as Row[];
  };
  const result = await inWorkflow(
    {
      settings: configured,
      sql,
      tools: { llm, call },
      progress: async (update) => {
        updates.push(update);
      },
    },
    () => runCheck({ projectId: project.id }),
  );

  expect(maxInFlight).toBe(10);
  expect(llm).toHaveBeenCalledTimes(12);
  expect(saved).toHaveLength(12);
  expect(overviewWrites).toHaveLength(13);
  expect(overviewWrites[0]).toMatch(/"answers":[1-5][,}]/);
  expect(overviewWrites.at(-1)).toEqual(
    expect.stringContaining('"engine":"chatgpt"'),
  );
  expect(overviewWrites.at(-1)).toEqual(
    expect.stringContaining('"engine":"gemini"'),
  );
  expect(overviewWrites.at(-1)).toEqual(expect.stringContaining('"answers":6'));
  expect(new Set(saved.map((pair) => pair.join(":")))).toEqual(
    new Set(
      prompts.flatMap(({ id }) =>
        project.engines.map((engine) => `${id}:${engine}`),
      ),
    ),
  );
  expect(updates).toEqual([
    expect.objectContaining({ percent: 0 }),
    expect.objectContaining({
      message: "Checked 10 of 12 answers",
      percent: 83,
    }),
    expect.objectContaining({
      message: "Checked 12 of 12 answers",
      percent: 100,
    }),
  ]);
  expect(result).toMatchObject({
    total: 12,
    attempted: 12,
    answered: 12,
    budgetStopped: false,
  });
});

it("never calls Perplexity or Claude for a project that still enables them", async () => {
  const configured = settings.parse({});
  const project = {
    ...defaultProject(configured),
    engines: ["perplexity", "claude"],
  };
  const llm = vi.fn<AppTools["llm"]>().mockResolvedValue({
    text: "",
    model: "fixture",
    run: "trun_fixture",
    billedMicros: 0,
  });
  const call = vi.fn<AppTools["call"]>();
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
  ) => {
    const query = statement.join("?");
    let rows: SqlRow[] = [];
    if (query.includes('SELECT id, config::text FROM "ai-search".projects')) {
      rows = [{ id: project.id, config: JSON.stringify(project) }];
    } else if (query.includes('FROM "ai-search".prompts AS prompts')) {
      rows = [{ id: "example", text: "Which shop sells fresh coffee beans?" }];
    }
    return rows as Row[];
  };
  const result = await inWorkflow(
    { settings: configured, sql, tools: { llm, call } },
    () => runCheck({ projectId: project.id }),
  );
  expect(llm).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    total: 0,
    attempted: 0,
    budgetStopped: false,
  });
});

it.each([false, true])(
  "enforces the per-run LLM limit when a request already has a reservation: %s",
  async (reserved) => {
    const llm = vi.fn<AppTools["llm"]>().mockResolvedValue({
      text: "response",
      model: "fixture",
      run: "trun_fixture",
      billedMicros: 0,
    });
    const call = vi.fn<AppTools["call"]>();
    const sql: AppSql = async <Row extends SqlRow>(
      statement: TemplateStringsArray,
    ) => {
      const query = statement.join("?");
      const project = defaultProject(settings.parse({}));
      const rows: SqlRow[] = query.includes("FOR UPDATE")
        ? [{ id: project.id, config: JSON.stringify(project) }]
        : query.includes("count(*)")
          ? [{ calls: maxLlmCallsPerRun }]
          : reserved && query.includes('SELECT id FROM "ai-search".tool_calls')
            ? [{ id: "previous-reservation" }]
            : [];
      return rows as Row[];
    };
    const result = await inWorkflow(
      { settings: settings.parse({}), sql, tools: { llm, call } },
      () =>
        cachedLlmCall(
          {
            projectId: "default",
            key: "read",
            tool: "llm:answer-read",
            ttlDays: 7,
          },
          { messages: [] },
        ),
    );
    expect(result.status).toBe("error");
    expect(llm).not.toHaveBeenCalled();
  },
);

it.each([
  {
    billedMicros: 250,
    recorded: 250,
    estimated: false,
    reply: {
      sentiment: null,
      ordinary: null,
      others: null,
      facts: null,
      recommends: null,
    },
  },
  { billedMicros: null, recorded: 518, estimated: true, reply: emptyReading },
])(
  "records the completed AI run with the correct cost source ($billedMicros)",
  async ({ billedMicros, recorded, estimated, reply }) => {
    const configured = settings.parse({});
    const project = defaultProject(configured);
    const llm = vi.fn<AppTools["llm"]>().mockResolvedValue({
      text: "fixture text",
      json: reply,
      model: "openai/gpt-4o-mini",
      run: "trun_fixture",
      billedMicros,
    });
    const writes: SqlParam[][] = [];
    const sql: AppSql = async <Row extends SqlRow>(
      statement: TemplateStringsArray,
      ...values: SqlParam[]
    ) => {
      const query = statement.join("?");
      let rows: SqlRow[] = [];
      if (query.includes("FOR UPDATE")) {
        rows = [{ id: project.id, config: JSON.stringify(project) }];
      } else if (query.includes('UPDATE "ai-search".tool_calls')) {
        writes.push(values);
        rows = [{ id: "recorded" }];
      }
      return rows as Row[];
    };
    const result = await inWorkflow(
      {
        settings: configured,
        sql,
        tools: { llm, call: vi.fn<AppTools["call"]>() },
      },
      () =>
        cachedLlmCall(
          {
            projectId: project.id,
            key: "read",
            tool: "llm:answer-read",
            ttlDays: 7,
          },
          {
            messages: [{ role: "user", content: "x".repeat(4000) }],
            maxTokens: 500,
          },
        ),
    );
    expect(result).toMatchObject({
      status: "ok",
      output: { json: emptyReading, warning: "" },
    });
    expect(writes).toEqual([
      [
        "completed",
        recorded,
        "trun_fixture",
        estimated,
        "test-check:default:read",
      ],
    ]);
  },
);

it.each(["cache write failure", "oversized result"])(
  "keeps the paid answer read in usage when there is a %s",
  async (scenario) => {
    const configured = settings.parse({});
    const project = { ...defaultProject(configured), engines: ["chatgpt"] };
    const toolRunId = "trn_answer_read";
    const usage: SqlParam[][] = [];
    const billed: SqlParam[][] = [];
    const saved: SqlParam[] = [];
    const oversized = scenario === "oversized result";
    let cacheAttempts = 0;
    const llm = vi.fn<AppTools["llm"]>().mockResolvedValue({
      text: "fixture text",
      json: emptyReading,
      model: "fixture",
      run: toolRunId,
      billedMicros: 287,
    });
    if (oversized)
      llm.mockRejectedValue({
        name: "ToolResultTooLargeError",
        run: toolRunId,
        billedMicros: 1_250_000,
      });
    const call = vi.fn<AppTools["call"]>().mockResolvedValue({
      output: {
        response: { text: "Water when the top inch of soil is dry." },
      },
      run: "trn_cloro",
      billedMicros: 2300,
    });
    const sql: AppSql = async <Row extends SqlRow>(
      statement: TemplateStringsArray,
      ...values: SqlParam[]
    ) => {
      const query = statement.join("?");
      let rows: SqlRow[] = [];
      if (query.includes('SELECT id, config::text FROM "ai-search".projects'))
        rows = [{ id: project.id, config: JSON.stringify(project) }];
      else if (query.includes('FROM "ai-search".prompts AS prompts'))
        rows = [{ id: "final", text: "How often should I water a fern?" }];
      else if (
        query.includes('UPDATE "ai-search".tool_calls') &&
        values[2] === toolRunId
      ) {
        billed.push(values);
        rows = [{ id: "settled" }];
      } else if (query.includes('INSERT INTO "ai-search".answers')) {
        saved.push(values[6]);
      } else if (query.includes('INSERT INTO "ai-search".tool_cache')) {
        cacheAttempts++;
        throw new Error("The cache write failed");
      }
      return rows as Row[];
    };

    const result = await inWorkflow(
      {
        settings: configured,
        sql,
        tools: { llm, call },
        async step(callback) {
          try {
            const value = await callback();
            usage.push(...billed);
            return value;
          } finally {
            billed.length = 0;
          }
        },
      },
      () => runCheck({ projectId: project.id }),
    );

    expect(llm).toHaveBeenCalledTimes(1);
    expect(cacheAttempts).toBe(oversized ? 0 : 1);
    expect(result).toMatchObject({ attempted: 1, answered: 1 });
    if (oversized) {
      const warning = `run ${toolRunId}, billed 125 credits`;
      expect(result?.warnings).toEqual([expect.stringContaining(warning)]);
      expect(saved).toEqual([expect.stringContaining(warning)]);
    }
    expect(usage).toEqual([
      [
        oversized ? "failed" : "completed",
        oversized ? 1_250_000 : 287,
        toolRunId,
        false,
        "test-check:default:read:final:chatgpt",
      ],
    ]);
  },
);

it.each([
  {
    tool: "llm:answer-read",
    invalid: '["not an answer read"]',
    complete: "fixture text",
  },
  {
    tool: "llm:perplexity/sonar",
    invalid: " ",
    complete: "Water when the soil is dry.",
  },
])(
  "replaces invalid cached output for $tool and records each paid call once",
  async ({ tool, invalid, complete }) => {
    const configured = settings.parse({});
    const project = defaultProject(configured);
    let cached: SqlParam = JSON.stringify({ text: invalid, model: "fixture" });
    const reservations = new Set<SqlParam>();
    const settlements: SqlParam[][] = [];
    const llm = vi
      .fn<AppTools["llm"]>()
      .mockResolvedValueOnce({
        text: invalid,
        ...(tool === "llm:answer-read" ? { json: ["not an answer read"] } : {}),
        model: "fixture",
        run: "trn_invalid",
        billedMicros: 250,
      })
      .mockResolvedValueOnce({
        text: complete,
        ...(tool === "llm:answer-read" ? { json: emptyReading } : {}),
        model: "fixture",
        run: "trn_complete",
        billedMicros: 300,
      });
    const sql: AppSql = async <Row extends SqlRow>(
      statement: TemplateStringsArray,
      ...values: SqlParam[]
    ) => {
      const query = statement.join("?");
      let rows: SqlRow[] = [];
      if (query.includes("FOR UPDATE")) {
        rows = [{ id: project.id, config: JSON.stringify(project) }];
      } else if (
        query.includes("SELECT result::text AS output") &&
        typeof cached === "string"
      ) {
        rows = [{ output: cached }];
      } else if (query.includes('DELETE FROM "ai-search".tool_cache')) {
        cached = null;
      } else if (
        query.includes('SELECT id FROM "ai-search".tool_calls') &&
        reservations.has(values[0])
      ) {
        rows = [{ id: values[0] }];
      } else if (query.includes('INSERT INTO "ai-search".tool_calls')) {
        reservations.add(values[0]);
      } else if (query.includes('UPDATE "ai-search".tool_calls')) {
        settlements.push(values.slice(0, 4));
        rows = [{ id: "recorded" }];
      } else if (query.includes('INSERT INTO "ai-search".tool_cache')) {
        cached = values[3];
      }
      return rows as Row[];
    };
    const call = (runId: string) =>
      inWorkflow(
        {
          settings: configured,
          sql,
          tools: { llm, call: vi.fn<AppTools["call"]>() },
        },
        () =>
          cachedLlmCall(
            { projectId: project.id, key: "read", tool, ttlDays: 7 },
            { messages: [] },
          ),
        runId,
      );

    const expected = {
      status: "ok",
      output: {
        text: complete,
        model: "fixture",
        ...(tool === "llm:answer-read"
          ? { json: emptyReading, warning: "" }
          : {}),
      },
    };
    if (tool === "llm:answer-read") {
      expect(await call("first")).toMatchObject({
        status: "error",
        error: expect.stringContaining("Invalid llm:answer-read response:"),
      });
    } else {
      expect(await call("first")).toEqual({
        status: "ok",
        output: { text: invalid, model: "fixture" },
      });
    }
    expect(cached).toBeNull();
    expect(await call("first")).toMatchObject({
      status: "error",
      error: "This LLM call was already reserved",
    });
    expect(await call("retry")).toEqual(expected);
    expect(await call("hit")).toEqual(expected);
    expect(llm).toHaveBeenCalledTimes(2);
    expect(settlements).toEqual([
      [
        tool === "llm:answer-read" ? "failed" : "completed",
        250,
        "trn_invalid",
        false,
      ],
      ["completed", 300, "trn_complete", false],
    ]);
  },
);

type FixtureContext = Pick<
  StepContext<AiSearchSettings>,
  "settings" | "sql"
> & {
  tools: Pick<AppTools, "llm" | "call">;
  progress?: StepContext["progress"];
  step?: (callback: () => Promise<object>) => Promise<object>;
};

async function inWorkflow<T>(
  context: FixtureContext,
  run: () => Promise<T>,
  runId = "test-check",
): Promise<T> {
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing workflow step storage");
  const contextKey = Symbol.for("graphed.workflow.context");
  const progressKey = Symbol.for("graphed.workflow.progress");
  const previousContext = Reflect.get(globalThis, contextKey);
  const previousProgress = Reflect.get(globalThis, progressKey);
  try {
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (ctx: FixtureContext) => Promise<object>) =>
        context.step
          ? context.step(() => callback(context))
          : callback(context),
    );
    Reflect.set(globalThis, progressKey, context.progress ?? (async () => {}));
    return await storage.run(
      { workflowMetadata: { workflowRunId: runId } },
      run,
    );
  } finally {
    Reflect.set(globalThis, contextKey, previousContext);
    Reflect.set(globalThis, progressKey, previousProgress);
  }
}

it.each([
  {
    tool: "llm:brand-draft",
    context: { domain: "example.com" },
    mixed: {
      brand: "North Star",
      aliases: ["North", "north", ""],
      competitors: [
        { name: "Rival", domain: "rival.com" },
        { name: "Rival", domain: "second.com" },
        { name: "North Star", domain: "example.com" },
        { name: "Broken", domain: "invalid" },
      ],
      about: "",
      topics: [],
      facts: [],
    },
    kept: {
      brand: "North Star",
      aliases: ["North"],
      competitors: [{ name: "Rival", domain: "rival.com" }],
    },
    unusable: {
      brand: "",
      aliases: [],
      competitors: [],
      about: "",
      topics: [],
      facts: [],
    },
  },
  {
    tool: "llm:write-prompts",
    context: { count: 2, questions: ["How do I choose a pot?"], previous: [] },
    mixed: {
      prompts: [
        { text: "Best pots for ferns?", topic: "Pots", funnel: "bottom" },
        { text: "Best pots for ferns?", topic: "Other", funnel: "bottom" },
        { text: "", topic: "Pots", funnel: "top" },
      ],
      keep: [0, 0, 12, -1],
    },
    kept: {
      prompts: [
        { text: "Best pots for ferns?", topic: "Pots", funnel: "bottom" },
      ],
      keep: [0],
    },
    unusable: { prompts: [], keep: [12] },
  },
  {
    tool: "llm:keyword-plan",
    context: { seeds: [] },
    mixed: {
      seeds: ["pots", "Pots", ""],
      combos: ["best pots for ferns", ""],
    },
    kept: { seeds: ["pots"], combos: ["best pots for ferns"] },
    unusable: { seeds: [""], combos: [""] },
  },
  {
    tool: "llm:keyword-picks",
    context: { count: 2, candidates: [["best pots for ferns", 30]] },
    mixed: {
      picks: [
        { index: 0, topic: "Pots" },
        { index: 0, topic: "Other" },
        { index: 22, topic: "Invented" },
      ],
    },
    kept: { picks: [{ index: 0, topic: "Pots" }] },
    unusable: { picks: [{ index: 22, topic: "Invented" }] },
  },
  {
    tool: "llm:answer-read",
    context: { tracked: [], answer: "Try Moss Den", facts: [] },
    mixed: { ...emptyReading, others: ["Moss Den", "moss den", ""] },
    kept: { others: ["Moss Den"], facts: [] },
    unusable: { ...emptyReading, others: [""] },
  },
])(
  "keeps valid structured items and reports unusable replies for $tool",
  async ({ tool, context, mixed, kept, unusable }) => {
    const configured = settings.parse({});
    const project = defaultProject(configured);
    const sql: AppSql = async <Row extends SqlRow>(
      statement: TemplateStringsArray,
    ) => {
      const query = statement.join("?");
      const rows: SqlRow[] = query.includes("FOR UPDATE")
        ? [{ id: project.id, config: JSON.stringify(project) }]
        : [];
      return rows as Row[];
    };
    for (const [reply, usable] of [
      [mixed, true],
      [unusable, false],
    ] as const) {
      const llm = vi.fn<AppTools["llm"]>().mockResolvedValue({
        text: "unusable model text",
        json: z.json().parse(reply),
        model: "fixture",
        run: "trn_fixture",
        billedMicros: 1,
      });
      const result = await inWorkflow(
        {
          settings: configured,
          sql,
          tools: { llm, call: vi.fn<AppTools["call"]>() },
        },
        () =>
          cachedLlmCall(
            { projectId: project.id, key: "mixed", tool, ttlDays: 7 },
            { messages: [{ role: "user", content: JSON.stringify(context) }] },
          ),
      );
      expect(llm).toHaveBeenCalledTimes(1);
      if (usable && result.status === "ok") {
        const { json, warning } = z
          .object({ json: z.json(), warning: z.string() })
          .parse(result.output);
        expect(json).toMatchObject(kept);
        expect(warning).toContain("Dropped");
      } else {
        expect(result).toMatchObject({
          status: "error",
          error: expect.stringContaining(`Invalid ${tool} response:`),
        });
        expect(usable).toBe(false);
      }
    }
  },
);
