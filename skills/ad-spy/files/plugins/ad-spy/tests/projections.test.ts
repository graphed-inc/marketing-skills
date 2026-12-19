import { AsyncLocalStorage } from "node:async_hooks";
import type { AppDatabase, AppSql } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { afterEach, expect, it, vi } from "vitest";
import { cellDetail, gapMatrix } from "../gaps.js";
import { settings, type Context } from "../inputs.js";
import competitors from "../queries/competitors.js";
import saveSettings from "../actions/save-settings.js";
import setup from "../queries/setup.js";
import setupSummary from "../queries/setup-summary.js";
import { initialSetup } from "../setup.js";
import type { ResearchSnapshot } from "../tables.js";
import { runPull, runRetag } from "../workflows/pull.js";

const config = settings.parse({
  brand: { name: "Brand", domain: "brand.example" },
  competitors: [
    { name: "Rival", domain: "rival.example" },
    { name: "Second", domain: "second.example" },
  ],
});
const done = { ...initialSetup(config), step: "done" };
const sql: AppSql = async () => [];
function queryContext(
  db: AppDatabase,
  sql: AppSql = () => {
    throw new Error("Unexpected raw SQL");
  },
): Context {
  return {
    db,
    settings: config,
    user: null,
    sql,
    get tools(): never {
      throw new Error("Unexpected tool access");
    },
  };
}
const runId = "research-1";
const createdAt = "2026-12-12T00:00:00.000Z";
const snapshot: ResearchSnapshot = {
  profile: {
    category: "Notebooks",
    personas: [],
    redditQueries: [],
    youtubeQueries: [],
  },
  matrix: { personas: ["Office workers"], needs: [["outcome", "Tidy desk"]] },
  voices: ["One", "Two"].map((text) => ({
    text,
    title: null,
    source: "reddit",
    url: "https://example.com",
    score: 1,
  })),
  voiceTags: [0, 1].map((index) => ({ index, persona: 0, need: 0, weight: 3 })),
  adIds: [],
  adTags: [],
  warnings: [],
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("gates a completed workspace with one install-row read", async () => {
  const statements: string[] = [];
  const db = drizzle(async (statement) => {
    statements.push(statement);
    if (statement.includes('from "ad-spy"."setup"'))
      return {
        rows: statement.startsWith('select "config"')
          ? [[JSON.stringify(config)]]
          : [
              [
                "install",
                3,
                JSON.stringify(done),
                JSON.stringify(config),
                "old-attempt",
              ],
            ],
      };
    return { rows: [] };
  });
  expect(await setup.handler({}, queryContext(db))).toMatchObject({
    step: "done",
    revision: 3,
    config,
  });
  expect(statements).toHaveLength(1);
  expect(statements[0]).toContain('from "ad-spy"."setup"');
});

it("backfills competitor totals once and ages out an ad at exactly seven days", async () => {
  vi.useFakeTimers();
  const firstSeen = "2026-12-05T12:00:00.000Z";
  vi.setSystemTime(new Date("2026-12-12T12:00:00.000Z"));
  const statements: string[] = [];
  let stored: string | undefined;
  const db = drizzle(async (statement, params) => {
    statements.push(statement);
    if (statement.includes('from "ad-spy"."setup"')) return { rows: [] };
    if (statement.startsWith('insert into "ad-spy"."competitor_summaries"')) {
      stored = String(params.at(-1));
      return { rows: [[stored]] };
    }
    if (statement.includes('from "ad-spy"."competitor_summaries"'))
      return { rows: stored ? [[stored]] : [] };
    if (statement.includes('from "ad-spy"."ads"'))
      return {
        rows: [
          [
            "rival.example",
            "meta",
            2,
            1,
            JSON.stringify([Date.parse(firstSeen)]),
          ],
        ],
      };
    return { rows: [] };
  });
  const ctx = queryContext(db, async () => {
    statements.push("ranked labels");
    return [];
  });
  expect((await competitors.handler({}, ctx)).competitors[0]).toMatchObject({
    newThisWeek: 1,
    platforms: { meta: { ads: 2, active: 1 } },
  });
  expect(stored).toBeDefined();
  expect(statements).toHaveLength(9);
  statements.length = 0;
  vi.setSystemTime(new Date("2026-12-12T12:00:00.001Z"));
  expect((await competitors.handler({}, ctx)).competitors[0]).toMatchObject({
    newThisWeek: 0,
  });
  expect(statements).toHaveLength(2);
  expect(statements[1]).toContain('from "ad-spy"."competitor_summaries"');
});

it("backfills a legacy matrix and its cells, then reads only the requested projections", async () => {
  const statements: string[] = [];
  let matrix: string | undefined;
  let evidence: string | undefined;
  let drafts: string | undefined;
  const db = drizzle(async (statement, params) => {
    statements.push(statement);
    if (statement.startsWith('insert into "ad-spy"."research_projections"'))
      matrix = String(params[1]);
    if (
      statement.startsWith('insert into "ad-spy"."research_cell_projections"')
    ) {
      evidence = String(params[3]);
      drafts = String(params[4]);
    }
    if (statement.includes('from "ad-spy"."research"')) {
      if (statement.includes('"research_projections"'))
        return {
          rows: [
            statement.includes('"research_cell_projections"')
              ? [runId, matrix ? runId : null, evidence ?? null, drafts ?? null]
              : [runId, matrix ?? null],
          ],
        };
      return {
        rows: [
          [runId, config.brand.domain, createdAt, JSON.stringify(snapshot)],
        ],
      };
    }
    return { rows: [] };
  });
  expect(await gapMatrix(db, config.brand.domain)).toMatchObject({
    gaps: [{ persona: 0, need: 0, voices: 2 }],
  });
  expect(matrix).toBeDefined();
  expect(evidence).toBeDefined();

  statements.length = 0;
  expect(await gapMatrix(db, config.brand.domain, runId)).toMatchObject({
    runId,
  });
  expect(
    await cellDetail(db, config.brand.domain, { runId, persona: 0, need: 0 }),
  ).toMatchObject({
    quotes: [{ quote: "One" }, { quote: "Two" }],
    ads: [],
    concepts: [],
  });
  expect(statements).toHaveLength(2);
  expect(statements[0]).toContain('"research_projections"');
  expect(statements[1]).toContain('"research_cell_projections"');
  expect(statements.join(" ")).not.toContain('"snapshot"');
});

it("loads a completed setup summary from stored totals and top gaps without reading the matrix", async () => {
  const statements: string[] = [];
  const topGaps = [{ runId, persona: 0, need: 0, score: 0.7 }];
  const db = drizzle(async (statement) => {
    statements.push(statement);
    if (statement.includes('from "ad-spy"."setup"'))
      return {
        rows: [
          ["install", 1, JSON.stringify(done), JSON.stringify(config), null],
        ],
      };
    if (statement.includes('from "ad-spy"."competitor_summaries"'))
      return {
        rows: [
          [
            JSON.stringify({
              stats: [
                {
                  competitor: "rival.example",
                  platform: "meta",
                  ads: 2,
                  active: 1,
                  firstSeen: [],
                },
              ],
              hooks: [{ competitor: null, label: "Notebooks", count: 2 }],
              angles: [],
            }),
          ],
        ],
      };
    if (statement.includes('"research_projections"."top_gaps"'))
      return { rows: [[runId, JSON.stringify(topGaps)]] };
    throw new Error(`Unexpected setup summary SQL: ${statement}`);
  });
  const data = await setupSummary.handler({}, queryContext(db));
  expect(data.summary?.competitors[0]?.platforms.meta).toEqual({
    ads: 2,
    active: 1,
  });
  expect(data.summary?.topGaps).toEqual(topGaps);
  expect(data.summary?.topHooks).toEqual([{ label: "Notebooks", count: 2 }]);
  expect(statements).toHaveLength(3);
  expect(statements[2]).not.toContain('"matrix"');
  expect(statements[2]).not.toContain('"snapshot"');
});

function inWorkflow<Result>(id: string, invoke: () => Promise<Result>) {
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing workflow step storage");
  vi.stubGlobal(Symbol.for("graphed.workflow.progress"), async () => {});
  return storage.run({ workflowMetadata: { workflowRunId: id } }, invoke);
}

it("refreshes competitor totals after a listing updates known ads", async () => {
  const statements: string[] = [];
  const db = drizzle(async (statement) => {
    statements.push(statement);
    if (statement.includes('from "ad-spy"."tool_cache"'))
      return {
        rows: [
          [
            JSON.stringify({
              ads: [{ creativeId: "CR456", lastShown: "2026-12-11" }],
            }),
          ],
        ],
      };
    if (
      statement.includes('from "ad-spy"."ads"') &&
      statement.startsWith('select "external_id"')
    )
      return { rows: [["CR456"]] };
    if (statement.startsWith('insert into "ad-spy"."runs"'))
      return { rows: [["pull"]] };
    return { rows: [] };
  });
  const context = {
    db,
    sql,
    settings: { ...config, platforms: ["google"] },
    log: console,
  };
  vi.stubGlobal(
    Symbol.for("graphed.workflow.context"),
    (callback: (ctx: typeof context) => Promise<object>) => callback(context),
  );
  const result = await inWorkflow("pull", () => runPull({ confirmed: true }));
  expect(result).toMatchObject({ observedListings: 2, newAds: 0 });
  const relevant = statements.filter(
    (statement) =>
      statement.startsWith('update "ad-spy"."ads"') ||
      statement.startsWith('insert into "ad-spy"."competitor_summaries"'),
  );
  expect(relevant).toEqual([
    expect.stringContaining('update "ad-spy"."ads"'),
    expect.stringContaining('insert into "ad-spy"."competitor_summaries"'),
    expect.stringContaining('update "ad-spy"."ads"'),
    expect.stringContaining('insert into "ad-spy"."competitor_summaries"'),
  ]);
});

it("refreshes the competitor projection inside a tagging step", async () => {
  const statements: string[] = [];
  const db = drizzle(async (statement) => {
    statements.push(statement);
    if (statement.includes('"tagged_at" is null'))
      return {
        rows: [
          ["meta:rival.example:123", "Notebooks", null, null, null, "image", null],
        ],
      };
    if (statement.startsWith('insert into "ad-spy"."runs"'))
      return { rows: [["retag"]] };
    if (statement.startsWith('update "ad-spy"."tool_calls"'))
      return { rows: [["settled"]] };
    return { rows: [] };
  });
  const context = {
    db,
    sql,
    settings: config,
    log: console,
    tools: {
      llm: async () => ({
        text: "fixture",
        model: "openai/gpt-4o-mini",
        run: "fixture",
        billedMicros: 0,
        json: [
          {
            index: 0,
            hook: "Notebooks",
            hookType: "offer",
            angle: "Less clutter",
            offer: null,
            creativeStyle: "static product",
            audience: "Office workers",
            emotions: [],
            painPoints: [],
            benefits: [],
            tags: [],
          },
        ],
      }),
    },
  };
  vi.stubGlobal(
    Symbol.for("graphed.workflow.context"),
    (callback: (ctx: typeof context) => Promise<object>) => callback(context),
  );
  await inWorkflow("retag", () => runRetag({ confirmed: true, ids: [] }));
  expect(
    statements.some((statement) =>
      statement.startsWith('update "ad-spy"."ads"'),
    ),
  ).toBe(true);
  expect(
    statements.some((statement) =>
      statement.startsWith('insert into "ad-spy"."competitor_summaries"'),
    ),
  ).toBe(true);
});

it("refreshes competitor summaries when saving workspace settings", async () => {
  const statements: string[] = [];
  const db = drizzle(async (statement) => {
    statements.push(statement);
    if (statement.startsWith('insert into "ad-spy"."setup"'))
      return { rows: [["install"]] };
    return { rows: [] };
  });
  await saveSettings.handler(config, queryContext(db, sql));
  expect(
    statements.some((statement) =>
      statement.startsWith('insert into "ad-spy"."competitor_summaries"'),
    ),
  ).toBe(true);
});
