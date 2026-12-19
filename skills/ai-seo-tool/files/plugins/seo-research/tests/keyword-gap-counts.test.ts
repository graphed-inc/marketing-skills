import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AppSql,
  SqlParam,
  SqlRow,
  WarehouseRow,
} from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { settings } from "../inputs.js";
import { rankedKeywordVolumeField } from "../keywords.js";
import keywordGapCounts from "../queries/keyword-gap-counts.js";
import { cachedToolCall } from "../workflows/paid-tools.js";
import { saveReport } from "../workflows/storage.js";

const overviewTool = "dataforseo:labs.domain_rank_overview.live";
const rankedTool = "dataforseo:labs.ranked_keywords.live";
const market = { location: 2840, language: "en" };
const filters = [[rankedKeywordVolumeField, ">=", 50]];
const cacheInput = {
  target: "rival.example",
  locationCode: 2840,
  languageCode: "en",
  filters,
};

function sqlSpy(run: (statement: string, params: SqlParam[]) => SqlRow[]) {
  const statements: string[] = [];
  const sql: AppSql = async <Row extends SqlRow>(
    strings: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const statement = strings.join("?");
    statements.push(statement);
    return run(statement, params) as Row[];
  };
  return { sql, statements };
}

it("backfills missing domains once, including empty results, and then reads only observations", async () => {
  let backfilled = false;
  let minimum = 50;
  const { sql, statements } = sqlSpy((statement, params) => {
    if (statement.includes(".projects")) return [];
    if (statement.includes("pg_advisory_xact_lock")) return [];
    if (statement.includes("DELETE FROM")) {
      // Changes are cleared before the sources are read, never with them.
      expect(statement).toContain(".keyword_count_changes");
      expect(statement).not.toMatch(/\.tool_cache|\.reports/);
      return [];
    }
    if (statement.includes("INSERT INTO")) {
      expect(statement).toContain(".keyword_count_backfills");
      expect(statement).toContain(".keyword_count_observations");
      expect(statement).toContain(".tool_cache");
      expect(statement).toContain(".reports");
      expect(params).toContain(
        JSON.stringify(["example.com", "rival.example"]),
      );
      backfilled = true;
      return [];
    }
    expect(statement).toContain(".keyword_count_observations");
    expect(statement).not.toMatch(/\.tool_cache|\.reports|jsonb_typeof|#>/);
    expect(params).toContain(
      JSON.stringify([[rankedKeywordVolumeField, ">=", minimum]]),
    );
    return [
      { domain: "example.com", backfilled, source: null, count: null },
      ...(backfilled
        ? [
            {
              domain: "rival.example",
              backfilled,
              source: "site-overview",
              count: 120,
            },
          ]
        : [{ domain: "rival.example", backfilled, source: null, count: null }]),
    ];
  });
  const context = {
    sql,
    settings: settings.parse({
      domain: "example.com",
      competitors: ["rival.example"],
      ...market,
    }),
  };
  expect(await keywordGapCounts.invoke({ minVolume: 50 }, context)).toEqual({
    "rival.example": 120,
  });
  expect(statements).toHaveLength(6);
  statements.length = 0;
  minimum = 150;
  expect(
    await keywordGapCounts.invoke({ minVolume: minimum }, context),
  ).toEqual({
    "rival.example": 120,
  });
  expect(statements).toHaveLength(2);
});

it("keeps legacy precedence, recency, zero counts, and invalid winner behavior", async () => {
  // Projection candidates after market, exact filter and expiry filtering.
  // Candidates arrive in descending recency within each domain.
  const fixture = [
    { domain: "example.com", source: "ranked-filtered", count: 80 },
    { domain: "example.com", source: "ranked-unfiltered", count: 90 },
    { domain: "example.com", source: "site-overview", count: 110 },
    { domain: "example.com", source: "domain-overview", count: 100 },
    { domain: "overview.example", source: "domain-overview", count: 150 },
    { domain: "overview.example", source: "site-overview", count: 140 },
    { domain: "unfiltered.example", source: "ranked-filtered", count: 25 },
    { domain: "unfiltered.example", source: "ranked-unfiltered", count: 35 },
    { domain: "filtered.example", source: "ranked-filtered", count: 0 },
    { domain: "invalid.example", source: "domain-overview", count: -2 },
    { domain: "invalid.example", source: "ranked-unfiltered", count: 42 },
    { domain: "expired.example", source: "site-overview", count: 200 },
  ];
  const { sql, statements } = sqlSpy((statement) => {
    if (statement.includes(".projects")) return [];
    expect(statement).toContain(".keyword_count_observations");
    expect(statement).toMatch(/expires_at > now\(\)/);
    expect(statement).toMatch(
      /filters = CASE WHEN sources.source = 'ranked-filtered'/,
    );
    expect(statement).toMatch(/ORDER BY .*recency DESC/);
    return fixture.map((row) => ({ ...row, backfilled: true }));
  });
  expect(
    await keywordGapCounts.invoke(
      { minVolume: 50 },
      {
        sql,
        settings: settings.parse({
          domain: "example.com",
          competitors: [
            "overview.example",
            "unfiltered.example",
            "filtered.example",
            "invalid.example",
            "expired.example",
          ],
          ...market,
        }),
      },
    ),
  ).toEqual({
    "example.com": 110,
    "overview.example": 150,
    "unfiltered.example": 35,
    "filtered.example": 0,
    "expired.example": 200,
  });
  expect(statements).toHaveLength(2);
});

async function withWorkflowContext<Result>(
  context: object,
  run: () => Promise<Result>,
) {
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const key = Symbol.for("graphed.workflow.context");
  const previous = Reflect.get(globalThis, key);
  try {
    Reflect.set(globalThis, key, (call: (value: object) => Promise<Result>) =>
      call(context),
    );
    return await storage.run(
      {
        workflowMetadata: { workflowRunId: "fixture-workflow" },
        stepMetadata: { stepId: "fixture-step" },
      },
      run,
    );
  } finally {
    Reflect.set(globalThis, key, previous);
  }
}

it.each([
  [
    overviewTool,
    { items: [{ metrics: { organic: { count: 115 } } }] },
    "domain-overview",
    115,
  ],
  [rankedTool, { total_count: 85 }, "ranked-filtered", 85],
] as const)(
  "projects the count atomically when %s is cached",
  async (tool, result, source, count) => {
    const { sql, statements } = sqlSpy((statement, params) => {
      if (statement.includes("INSERT INTO tool_cache")) {
        expect(statement).toContain("INSERT INTO keyword_count_observations");
        expect(statement).toMatch(/RETURNING .*expires_at/);
        expect(params).toContain(source);
        expect(params).toContain(count);
        expect(params).toContain(cacheInput.target);
      }
      return [];
    });
    await withWorkflowContext(
      {
        sql,
        tools: {
          call: { start: async () => ({ run: "fixture-run" }) },
          run: () => ({
            status: async () => ({
              status: "ready",
              run: "fixture-run",
              billedMicros: null,
              output: { tasks: [{ result: [result] }] },
            }),
          }),
        },
      },
      () => cachedToolCall("default", tool, cacheInput),
    );
    expect(
      statements.filter((statement) =>
        statement.includes("keyword_count_observations"),
      ),
    ).toHaveLength(1);
  },
);

it("projects a site-overview count from the report that was actually saved", async () => {
  const { sql, statements } = sqlSpy((statement, params) => {
    if (statement.includes("set_config")) return [];
    expect(statement).toContain("INSERT INTO reports");
    expect(statement).toContain("INSERT INTO keyword_count_observations");
    expect(statement).toMatch(/RETURNING .*completed_at/);
    expect(params).toContain(125);
    return [];
  });
  const input: WarehouseRow & { domain: string; projectId: string } = {
    domain: "example.com",
    projectId: "default",
    ...market,
  };
  const output = { rankedKeywordCount: 125 };
  expect(
    await withWorkflowContext({ sql }, () =>
      saveReport("site-overview", input, output),
    ),
  ).toBe(output);
  expect(statements).toHaveLength(2);
  expect(statements[0]).toContain("seo_research.counts_saved");
});
