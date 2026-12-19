import type { AppSql, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { sourceSelection } from "../inputs.js";
import { readKeywordSources, resolveQueueKeywords } from "../sources.js";

const reports = [
  {
    projectId: "north",
    runId: "run-new",
    completedAt: "2026-12-08",
    keywords: [{ keyword: "espresso beans", volume: 900, kd: 30 }],
  },
  {
    projectId: "north",
    runId: "run-old",
    completedAt: "2026-11-08",
    keywords: [
      { keyword: "espresso beans", volume: 700, kd: 28 },
      { keyword: "decaf beans", volume: 400, kd: 12 },
      { keyword: "cold brew beans", volume: 1900, difficulty: 18 },
      { keyword: "mocha beans", volume: 300, kd: 0, difficulty: 40 },
    ],
  },
  {
    projectId: "west",
    runId: "run-west",
    completedAt: "2026-12-09",
    keywords: [{ keyword: "tea leaves", volume: 100, kd: 5 }],
  },
];

/** Answers report reads as Postgres would for the project and run asked for. */
const sql: AppSql = async <Row extends SqlRow>(
  statement: TemplateStringsArray,
  ...params: SqlParam[]
) => {
  const query = statement.join("?");
  let rows: SqlRow[] = [];
  if (query.includes('"seo-research".projects'))
    rows = [{ id: String(params[0]), domain: `${params[0]}.example` }];
  if (query.includes('"seo-research".reports')) {
    const run = /run_id = \?/.test(query)
      ? params.find((value) => String(value).startsWith("run-"))
      : undefined;
    rows = reports
      .filter(
        ({ projectId, runId }) =>
          params.includes(projectId) && (!run || run === runId),
      )
      .slice(0, 1)
      .map(({ runId, completedAt, keywords }) => ({
        runId,
        completedAt,
        result: JSON.stringify({ shortlist: keywords }),
      }));
  }
  return rows as Row[];
};

const shortlist = (keyword: string, runId?: string) =>
  sourceSelection.parse({
    source: "shortlist",
    keywords: [keyword],
    ...(runId ? { runId } : {}),
  });

it("queues a keyword that only an older report has, with that report's metrics", async () => {
  expect(
    await resolveQueueKeywords(sql, "north", shortlist("decaf beans", "run-old")),
  ).toMatchObject([
    { keyword: "decaf beans", metrics: { volume: 400, kd: 12 } },
  ]);
  expect(
    await resolveQueueKeywords(
      sql,
      "north",
      shortlist("espresso beans", "run-old"),
    ),
  ).toMatchObject([{ metrics: { volume: 700, kd: 28 } }]);
});

it("keeps the difficulty from a report that saved it under its older name", async () => {
  const [coldBrew] = await resolveQueueKeywords(
    sql,
    "north",
    shortlist("cold brew beans", "run-old"),
  );
  expect(coldBrew.metrics).toEqual({
    volume: 1900,
    kd: 18,
    intent: null,
    cpc: null,
  });
  expect(
    await resolveQueueKeywords(sql, "north", shortlist("mocha beans", "run-old")),
  ).toMatchObject([{ metrics: { kd: 0 } }]);
  expect(
    (await readKeywordSources(sql, "north", undefined, 100, 0, "run-old"))
      .shortlist?.keywords,
  ).toContainEqual(
    expect.objectContaining({ keyword: "cold brew beans", kd: 18 }),
  );
});

it("still reads the latest report when the selection names none", async () => {
  expect(
    await resolveQueueKeywords(sql, "north", shortlist("espresso beans")),
  ).toMatchObject([{ metrics: { volume: 900, kd: 30 } }]);
  await expect(
    resolveQueueKeywords(sql, "north", shortlist("decaf beans")),
  ).rejects.toThrow("no longer in the selected source");
});

it("never reads another project's report", async () => {
  await expect(
    resolveQueueKeywords(sql, "north", shortlist("tea leaves", "run-west")),
  ).rejects.toThrow("no longer available");
  expect(
    (await readKeywordSources(sql, "north", undefined, 100, 0, "run-west")).shortlist,
  ).toBeNull();
  expect(
    (await readKeywordSources(sql, "west", undefined, 100, 0, "run-west")).shortlist,
  ).toMatchObject({ runId: "run-west" });
});

it("explains a deleted report, and a manual keyword still works", async () => {
  await expect(
    resolveQueueKeywords(sql, "north", shortlist("decaf beans", "run-gone")),
  ).rejects.toThrow("no longer available");
  expect(
    await resolveQueueKeywords(
      sql,
      "north",
      sourceSelection.parse({ source: "manual", keywords: ["decaf beans"] }),
    ),
  ).toMatchObject([{ keyword: "decaf beans", metrics: { volume: null } }]);
});
