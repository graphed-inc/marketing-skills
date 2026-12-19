import type { AppSql, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { availableEngines, engineConfigs } from "../engines.js";
import { settings, type Engine, type Project } from "../inputs.js";
import { rivalPromptWins, score } from "../metrics.js";
import type {
  OverviewAnswer,
  OverviewCounts,
  OverviewSlice,
} from "../overview-rollups.js";
import { defaultProject, updateProject } from "../projects.js";
import overview from "../queries/overview.js";

it("serves a materialized overview without querying saved answers", async () => {
  const statements: string[] = [];
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
  ) => {
    const query = statement.join("?");
    statements.push(query);
    const rows: SqlRow[] = query.includes("overview_run_stats")
      ? [{ runId: null }]
      : [];
    return rows as Row[];
  };

  const result = await overview.handler(overview.input.parse({}), {
    sql,
    settings: settings.parse({}),
  });
  expect(result.answers).toBe(0);
  expect(statements).toHaveLength(2);
  expect(
    statements.some((statement) => statement.includes("overview_run_stats")),
  ).toBe(true);
  expect(
    statements.every((statement) => !statement.includes('"ai-search".answers')),
  ).toBe(true);
});

it("backfills saved answers once and reads the stored result on the next request", async () => {
  const statements: string[] = [];
  let ready = false;
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
  ) => {
    const query = statement.join("?");
    statements.push(query);
    let rows: SqlRow[] = [];
    if (query.includes("FOR NO KEY UPDATE")) rows = [{ ready }];
    if (query.includes("SET overview_ready")) ready = true;
    if (query.includes("overview_run_stats") && ready) rows = [{ runId: null }];
    return rows as Row[];
  };
  const load = () =>
    overview.handler(overview.input.parse({}), {
      sql,
      settings: settings.parse({}),
    });

  await load();
  expect(ready).toBe(true);
  expect(
    statements.filter((statement) => statement.includes("prompt_text")),
  ).toHaveLength(1);
  statements.length = 0;
  await load();
  expect(statements).toHaveLength(2);
  expect(
    statements.some((statement) => statement.includes('"ai-search".answers')),
  ).toBe(false);
});

type FixtureAnswer = OverviewAnswer & { engine: Engine; runId: string };
const newest = "2026-12-12T00:00:00.000001Z";
const cutoff = "2026-11-13T00:00:00.000001Z";
const expired = "2026-11-13T00:00:00.000000Z";
const cutoffFor = (days: number) =>
  days === 30 ? cutoff : "2026-11-14T00:00:00.000001Z";
const cite = (domain: string) => ({
  domain,
  url: `https://${domain}`,
  title: "",
  position: 1,
});
const mention = (key: string, position: number, firstPick = false) => ({
  key,
  name: key,
  position,
  firstPick,
  sentiment: null,
  why: "",
});
const rival = mention("rival.example", 2, true);
const other = mention("other.example", 1);
const mine = mention("me", 1, true);
function answer(
  promptId: string,
  fields: Partial<FixtureAnswer> = {},
): FixtureAnswer {
  return {
    runId: "partial",
    engine: "chatgpt",
    capturedAt: newest,
    promptId,
    promptText: promptId,
    ok: true,
    branded: false,
    factFlags: 0,
    mentions: [],
    sources: [],
    ...fields,
  };
}
const answers = [
  answer("repeated", {
    promptText: "Latest prompt",
    mentions: [rival, other],
    sources: [
      cite("a.brand.example"),
      cite("b.brand.example"),
      cite("a.rival.example"),
    ],
  }),
  answer("repeated", {
    engine: "meta-ai",
    promptText: "Same instant, later engine",
    mentions: [rival],
  }),
  answer("another", {
    mentions: [mine, rival],
    sources: [cite("brand.example")],
    factFlags: 2,
  }),
  answer("branded", { branded: true, mentions: [rival], factFlags: 1 }),
  answer("failed", { ok: false, mentions: [mine], factFlags: 1 }),
  answer("repeated", {
    runId: "boundary",
    promptText: "Earlier prompt",
    capturedAt: cutoff,
    mentions: [rival, other],
    sources: [cite("new.brand.example")],
  }),
  answer("too-old", {
    runId: "boundary",
    capturedAt: expired,
    mentions: [mine],
    factFlags: 9,
  }),
  answer("old-engine", {
    runId: "boundary",
    engine: "perplexity",
    capturedAt: expired,
    mentions: [rival],
  }),
  answer("old-run", {
    runId: "expired",
    capturedAt: expired,
    mentions: [rival],
  }),
];

function legacyResult(
  project: Project,
  input: ReturnType<typeof overview.input.parse>,
) {
  const rows = answers
    .filter(
      (row) =>
        (!input.engine || row.engine === input.engine) &&
        (input.runId
          ? row.runId === input.runId
          : row.capturedAt >= cutoffFor(input.days)),
    )
    .sort(
      (a, b) =>
        b.capturedAt.localeCompare(a.capturedAt) ||
        b.runId.localeCompare(a.runId) ||
        a.promptId.localeCompare(b.promptId) ||
        a.engine.localeCompare(b.engine),
    );
  const runs = [...new Set(rows.map(({ runId }) => runId))].reverse();
  const enginesFor = (rows: FixtureAnswer[]) =>
    [
      ...new Set([
        ...availableEngines(project.engines),
        ...rows.map(({ engine }) => engine),
      ]),
    ]
      .filter((engine) => !input.engine || engine === input.engine)
      .map((engine) => ({
        engine,
        name: engineConfigs[engine].name,
        brands: score(
          project,
          rows.filter((row) => row.engine === engine),
        ),
      }));
  return {
    days: input.days,
    projectId: project.id,
    answers: rows.filter(({ ok }) => ok).length,
    factFlags: rows.reduce((sum, { factFlags }) => sum + factFlags, 0),
    rivalWins: rivalPromptWins(project, rows),
    brands: score(project, rows),
    engines: enginesFor(rows),
    trend: runs.map((runId) => {
      const group = rows.filter((row) => row.runId === runId);
      return {
        runId,
        capturedAt: new Date(group[0]?.capturedAt ?? "").toISOString(),
        brands: score(project, group),
        engines: enginesFor(group),
      };
    }),
  };
}

type PersistedStats = {
  run_id: string;
  engine: Engine;
  first_captured_at: string;
  last_captured_at: string;
  latest_prompt_id: string;
  totals: OverviewCounts;
  slices: OverviewSlice[];
};

it("matches the original scoring after backfill, across cutoffs, engine filters, partial runs and project edits", async () => {
  const configured = settings.parse({
    brand: "Brand",
    domain: "brand.example",
    competitors: [{ name: "Rival", domain: "rival.example" }],
  });
  let project: Project = {
    ...defaultProject(configured),
    engines: ["chatgpt", "gemini"],
  };
  let ready = false;
  let persisted: PersistedStats[] = [];
  const statements: string[] = [];
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
    ...values: SqlParam[]
  ) => {
    const query = statement.join("?");
    statements.push(query);
    let rows: SqlRow[] = [];
    if (query.includes("FOR NO KEY UPDATE")) rows = [{ ready }];
    else if (query.includes("SET overview_ready")) ready = true;
    else if (query.includes("DELETE FROM")) rows = [];
    else if (query.includes('INSERT INTO "ai-search".overview_run_stats')) {
      expect(typeof values[1]).toBe("string");
      if (typeof values[1] === "string") persisted = JSON.parse(values[1]);
    } else if (query.includes('FROM "ai-search".answers')) {
      rows = [...answers]
        .sort(
          (a, b) =>
            a.runId.localeCompare(b.runId) ||
            a.engine.localeCompare(b.engine) ||
            a.capturedAt.localeCompare(b.capturedAt) ||
            a.promptId.localeCompare(b.promptId),
        )
        .map((row) => ({ ...row, data: JSON.stringify(row) }));
    } else if (query.includes('LEFT JOIN "ai-search".overview_run_stats')) {
      expect(query).toContain("stats.last_captured_at >= bounds.cutoff");
      expect(query).toContain(
        "(slice->>'capturedAt')::timestamptz >= bounds.cutoff",
      );
      const runId = values[1];
      const engine = values[2];
      const cutoff = cutoffFor(Number(values[0]));
      if (ready) {
        const selected = persisted.filter(
          (row) =>
            (!engine || engine === row.engine) &&
            (runId ? row.run_id === runId : row.last_captured_at >= cutoff),
        );
        const byRank = [...selected].sort(
          (a, b) =>
            b.run_id.localeCompare(a.run_id) ||
            a.engine.localeCompare(b.engine),
        );
        rows = selected
          .sort(
            (a, b) =>
              b.last_captured_at.localeCompare(a.last_captured_at) ||
              b.run_id.localeCompare(a.run_id) ||
              a.latest_prompt_id.localeCompare(b.latest_prompt_id) ||
              a.engine.localeCompare(b.engine),
          )
          .map((row) => ({
            runId: row.run_id,
            engine: row.engine,
            capturedAt: row.last_captured_at,
            tieRank: byRank.indexOf(row) + 1,
            counts: JSON.stringify(
              runId || row.first_captured_at >= cutoff
                ? [row.totals]
                : row.slices
                    .filter((slice) => slice.capturedAt >= cutoff)
                    .map(({ counts }) => counts),
            ),
          }));
        if (!rows.length) rows = [{ runId: null }];
      }
    } else if (query.includes('INSERT INTO "ai-search".projects')) {
      expect(values[0]).toBe(project.id);
    } else if (query.includes('UPDATE "ai-search".projects SET config')) {
      if (typeof values[0] !== "string")
        throw new Error("Expected project config");
      project = { ...JSON.parse(values[0]), id: project.id };
    } else if (query.includes('FROM "ai-search".projects')) {
      rows = [{ id: project.id, config: JSON.stringify(project) }];
    } else {
      throw new Error(`Unexpected SQL: ${query}`);
    }
    return rows as Row[];
  };
  async function compare(parameters: {
    days?: number;
    engine?: Engine;
    runId?: string;
  }) {
    const input = overview.input.parse(parameters);
    expect(
      await overview.handler(input, { sql, settings: configured }),
    ).toEqual(legacyResult(project, input));
  }

  await compare({});
  expect(statements).toHaveLength(9);
  expect(persisted).toHaveLength(5);
  statements.length = 0;
  await compare({});
  await compare({ days: 29 });
  await compare({ engine: "chatgpt" });
  await compare({ engine: "perplexity" });
  await compare({ runId: "boundary" });
  await compare({ runId: "expired" });
  const beforeEdit = statements.length;
  await updateProject(sql, configured, project.id, {
    brand: "Renamed Brand",
    domain: "new.brand.example",
    competitors: [{ name: "New Rival", domain: "other.example" }],
    engines: ["meta-ai"],
  });
  expect(statements).toHaveLength(beforeEdit + 3);
  await compare({});
  expect(statements).toHaveLength(17);
  expect(
    statements.every((statement) => !statement.includes('"ai-search".answers')),
  ).toBe(true);
});
