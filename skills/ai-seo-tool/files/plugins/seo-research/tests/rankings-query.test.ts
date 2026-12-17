import type { AppSql, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { settings } from "../inputs.js";
import rankHistory from "../queries/rank-history.js";
import rankSummary from "../queries/rank-summary.js";
import rankings from "../queries/rankings.js";

it("returns compact rankings and loads 90 days of snapshots for only the requested keyword", async () => {
  const domain = "2cuploam.example";
  const themes = [
    "plant stands for flats",
    "pots for shady rooms",
    "repotting a large fern",
    "soil for small pots",
    "watering plants on holiday",
  ];
  const tracked = themes.flatMap((theme) =>
    Array.from({ length: 10 }, (_, index) => `${theme} ${index}`),
  );
  const competitors = { "mossden.example": 3, "ferndepot.example": 6 };
  const allPositions = tracked.flatMap((keyword) =>
    Array.from({ length: 90 }, (_, offset) => {
      const day = new Date(Date.UTC(2026, 8, 15 + offset))
        .toISOString()
        .slice(0, 10);
      const position = 21 - Math.floor(offset / 7);
      const rankedDomains = new Map([
        [3, "mossden.example"],
        [6, "ferndepot.example"],
        [position, domain],
      ]);
      return {
        keyword,
        day,
        position,
        url: `https://${domain}/potting-soil/`,
        depth: 20,
        competitors: JSON.stringify(competitors),
        serp: JSON.stringify(
          Array.from({ length: 10 }, (_, index) => {
            const rank = index + 1;
            const host =
              rankedDomains.get(rank) ?? `plant-site-${rank}.example`;
            return {
              domain: host,
              position: rank,
              url: `https://${host}/potting-soil/`,
            };
          }),
        ),
      };
    }),
  );
  const summaryRows: SqlRow[] = tracked.map((keyword) => ({
    keyword,
    day: "2026-12-13",
    position: 9,
    url: `https://${domain}/potting-soil/`,
    previous_day: "2026-12-06",
    previous_position: 10,
  }));
  const sql: AppSql = async <Row extends SqlRow>(
    parts: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const statement = parts.join("?");
    if (statement.includes('FROM "seo-research".projects')) return [];
    if (statement.includes("LEFT JOIN LATERAL")) {
      expect(statement).not.toMatch(/\.serp|\.competitors/);
      return summaryRows as Row[];
    }
    const keyword = params.at(-1);
    const rows: SqlRow[] =
      typeof keyword === "string"
        ? allPositions.filter((row) => row.keyword === keyword)
        : allPositions;
    return rows as Row[];
  };
  const ctx = { sql, settings: settings.parse({ domain }) };
  const keyword = "repotting a large fern 7";
  const [before, summary, history] = await Promise.all([
    rankings.invoke({}, ctx),
    rankSummary.invoke({}, ctx),
    rankHistory.invoke({ keyword }, ctx),
  ]);
  expect(summary).toEqual(
    before.map(({ keyword, latest, history, change, status }) => ({
      keyword,
      position: latest?.position ?? null,
      url: history.at(-1)?.url ?? null,
      change,
      status,
    })),
  );
  expect(summary).toHaveLength(50);
  expect(history).toEqual(
    before.find((row) => row.keyword === keyword)?.history,
  );
  expect(history).toHaveLength(90);
  expect(history.at(-1)?.competitors).toEqual(competitors);
  expect(history.at(-1)?.serp).toHaveLength(10);

  const bytes = (value: object) => Buffer.byteLength(JSON.stringify(value));
  expect(bytes(summary)).toBeLessThan(bytes(before) / 100);
  expect(bytes(summary) + bytes(history)).toBeLessThan(bytes(before) / 40);
});
