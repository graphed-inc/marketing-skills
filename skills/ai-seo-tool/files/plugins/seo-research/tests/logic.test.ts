import type { AppTools, WarehouseRow } from "@graphed/cloud-sdk";
import { describe, expect, it, vi } from "vitest";
import { keywordGap, linkGap } from "../gap.js";
import { gapInput, settings } from "../inputs.js";
import type { RankedKeyword } from "../keywords.js";
import { rankMover } from "../rankings.js";
import {
  decliningQueries,
  periodComparison,
  strikingDistanceQueries,
  topQueries,
} from "../search-console.js";
import {
  cacheExpiresAt,
  cacheKey,
  dataForSeo,
  researchTools,
} from "../tool-results.js";

const ranking = (
  keyword: string,
  position: number,
  volume = 100,
): RankedKeyword => ({
  keyword,
  position,
  volume,
  kd: 23,
  cpc: 3,
  intent: "commercial",
  aio: false,
  avgRd: null,
  url: "https://example.org/",
  trafficEstimate: null,
});

it("validates and normalizes plugin settings and excludes gaps against the same domain", () => {
  expect(settings.parse({ domain: "HTTPS://www.Example.ORG/foo" })).toEqual({
    domain: "example.org",
    competitors: [],
    location: 2840,
    language: "en",
    weeklyAudit: false,
  });
  expect(settings.safeParse({ domain: "example.org:8080" }).success).toBe(
    false,
  );
  expect(
    gapInput.safeParse({
      domain: "example.org",
      competitors: ["www.example.org"],
    }).success,
  ).toBe(false);
});

it("finds weak and missing keywords across competitors and ignores brand and low-volume rows", () => {
  const rows = keywordGap(
    "first.example",
    [ranking("analytics tools", 35), ranking("budget reports", 8)],
    [
      {
        domain: "second.example",
        keywords: [
          ranking("analytics tools", 2),
          ranking("budget reports", 3),
          ranking("second pricing", 1),
        ],
      },
      {
        domain: "third.example",
        keywords: [
          ranking("analytics tools", 14),
          ranking("analytics tools", 5),
          ranking("conversion reports", 20),
          ranking("small term", 1, 10),
          ranking("off page two", 21),
        ],
      },
    ],
    50,
  );
  expect(rows).toMatchObject([
    {
      keyword: "analytics tools",
      gap: "weak",
      yourPosition: 35,
      competitors: {
        "second.example": { position: 2 },
        "third.example": { position: 5 },
      },
    },
    { keyword: "conversion reports", gap: "missing", yourPosition: null },
  ]);
});

it("combines intersecting backlinks without adding duplicates to per-competitor counts", () => {
  const single = (backlinks: number, rank: number) => ({
    items: [
      {
        domain_intersection: {
          1: { target: "referrer.example", backlinks, rank },
        },
      },
    ],
  });
  expect(
    linkGap(["a.example", "b.example"], [single(7, 9), single(2, 5)], {
      items: [
        {
          domain_intersection: {
            1: { target: "referrer.example", backlinks: 5, rank: 10 },
            2: {
              target: "referrer.example",
              backlinks: 3,
              rank: 4,
              referring_pages: 1,
            },
          },
        },
      ],
    }),
  ).toEqual([
    {
      domain: "referrer.example",
      rank: 10,
      count: 2,
      links: { "a.example": 7, "b.example": 3 },
      dofollow: true,
    },
  ]);
});

describe("tool lookups", () => {
  it("normalizes nested key order while preserving tool, value, and array order", () => {
    const key = cacheKey("tool-a", {
      z: ["a", "b"],
      options: { x: 1, y: true },
    });
    expect(key).toBe(
      cacheKey("tool-a", { options: { y: true, x: 1 }, z: ["a", "b"] }),
    );
    expect(key).not.toBe(
      cacheKey("tool-a", { z: ["b", "a"], options: { x: 1, y: true } }),
    );
    expect(key).not.toBe(
      cacheKey("tool-b", { z: ["a", "b"], options: { x: 1, y: true } }),
    );
    expect(cacheExpiresAt("serper:search", 100)).toBe(100 + 86_400_000);
    expect(
      cacheExpiresAt("dataforseo:serp.google.organic.live.advanced", 100),
    ).toBe(100 + 86_400_000);
    expect(cacheExpiresAt("dataforseo:labs.ranked_keywords.live", 100)).toBe(
      100 + 7 * 86_400_000,
    );
  });

  it("coalesces identical calls within one run and accounts for billed and estimated results", async () => {
    const call = vi
      .fn<AppTools["call"]>()
      .mockResolvedValueOnce({
        run: "trun_a",
        billedMicros: 1_150,
        output: { organic: [] },
      })
      .mockResolvedValueOnce({
        run: "trun_b",
        billedMicros: null,
        output: null,
      });
    const research = researchTools(call);
    await Promise.all([
      research.lookup("serper:search", { q: "test", page: 1 }),
      research.lookup("serper:search", { page: 1, q: "test" }),
    ]);
    await research.lookup("serper:search", { q: "test", page: 2 });
    expect(call).toHaveBeenCalledTimes(2);
    expect(research.usage).toEqual([
      { tool: "serper:search", run: "trun_a", billedMicros: 1_150 },
      {
        tool: "serper:search",
        run: "trun_b",
        billedMicros: 1_150,
        estimated: true,
      },
    ]);
    expect(() =>
      dataForSeo({
        tasks: [{ status_code: 40501, status_message: "invalid target" }],
      }),
    ).toThrow("invalid target");
  });
});

it("distinguishes rank changes, entries, losses, and missing baselines", () => {
  const latest = { day: "2026-12-11", position: 8 };
  const previous = { day: "2026-12-03", position: 12 };
  expect(
    rankMover([previous, latest, { day: "2026-12-05", position: 5 }], 7),
  ).toMatchObject({ latest, previous, change: 4, status: "up" });
  expect(rankMover([previous, { ...latest, position: null }], 7)).toMatchObject(
    { status: "lost", change: null },
  );
  expect(rankMover([{ ...previous, position: null }, latest], 7)).toMatchObject(
    { status: "entered", change: null },
  );
  expect(rankMover([latest], 7)).toMatchObject({
    status: "no-baseline",
    previous: null,
  });
});

function warehouseWith(rows: WarehouseRow[]) {
  return vi
    .fn<AppTools["warehouse"]["query"]>()
    .mockResolvedValueOnce({
      columns: ["database"],
      rows: [{ database: "gsc_alpha" }, { database: "bad`identifier" }],
    })
    .mockResolvedValueOnce({
      columns: ["site", "last"],
      rows: [
        { site: "https://www.acme.example/", last: "2026-12-07" },
        { site: "sc-domain:acme.example", last: "2026-12-06" },
        { site: "https://acme.example.evil.invalid/", last: "2026-12-08" },
      ],
    })
    .mockResolvedValueOnce({ columns: [], rows });
}

it("reads striking-distance queries with a bound property and inclusive position limits", async () => {
  const query = warehouseWith([
    { query: "lower boundary", pos: 8, impr: "200", clk: "5" },
    { query: "upper boundary", pos: 20, impr: 100, clk: 2 },
    { query: "page one", pos: 7.99 },
    { query: "page three", pos: 20.01 },
    { query: "no impressions", pos: null },
  ]);
  const report = await strikingDistanceQueries(
    { query },
    { domain: "www.acme.example", days: 14, limit: 20 },
  );
  expect(query).toHaveBeenCalledTimes(3);
  expect(query).toHaveBeenLastCalledWith({
    sql: expect.stringContaining("HAVING pos >= 8 AND pos <= 20"),
    params: {
      site: "sc-domain:acme.example",
      through: "2026-12-06",
      days: 14,
      limit: 20,
      brandTerms: ["acme"],
    },
  });
  expect(report).toMatchObject({
    connected: true,
    site: "sc-domain:acme.example",
    data: [
      { query: "lower boundary", position: 8, impressions: 200, clicks: 5 },
      { query: "upper boundary", position: 20, impressions: 100, clicks: 2 },
    ],
  });
});

it("withholds changes when the baseline has no coverage", async () => {
  const query = warehouseWith([
    { period: "current", pos: "12.5", impr: 20, clk: 7 },
  ]);
  await expect(
    periodComparison({ query }, { domain: "acme.example" }),
  ).resolves.toMatchObject({
    data: {
      current: { position: 12.5 },
      coverage: { complete: false },
      change: { clicks: null, impressions: null, position: null },
    },
  });
});

it("requires all observed dates in both windows, even if totals are positive", async () => {
  for (const days of [6, 90]) {
    const query = warehouseWith([
      { period: "current", covered: "90", pos: 12, impr: 20, clk: 7 },
      { period: "previous", covered: days, pos: 15, impr: 10, clk: 4 },
    ]);
    const { data } = await periodComparison(
      { query },
      { domain: "acme.example", days: 90 },
    );
    expect(data.coverage).toEqual({
      days: 90,
      current: 90,
      previous: days,
      complete: days === 90,
    });
    expect(data.change).toEqual(
      days === 90
        ? { clicks: 3, impressions: 10, position: -3 }
        : { clicks: null, impressions: null, position: null },
    );
  }
});

it("suppresses declines with incomplete or unknown keyword history", async () => {
  for (const days of [null, 29, 30]) {
    const query = warehouseWith([
      { query: "trail map", clk: 3, previous: 12, change: -9 },
      { query: null, currentDays: days, previousDays: 30 },
    ]);
    const result = await decliningQueries(
      { query },
      { domain: "acme.example", days: 30 },
    );
    expect(result.coverage.complete).toBe(days === 30);
    expect(result.data).toHaveLength(days === 30 ? 1 : 0);
  }
});

it("returns a disconnected response if the warehouse has no matching property", async () => {
  const query = vi
    .fn<AppTools["warehouse"]["query"]>()
    .mockResolvedValue({ columns: ["database"], rows: [] });
  await expect(
    topQueries({ query }, { domain: "acme.example" }),
  ).resolves.toEqual({ connected: false, site: null, data: [] });
});

it("retries a failed Lighthouse result instead of caching it in research lookups", async () => {
  const tool = "dataforseo:on_page.lighthouse.live.json";
  const input = { url: "https://example.test/" };
  const call = vi
    .fn<AppTools["call"]>()
    .mockResolvedValueOnce({
      run: "trn_failed",
      billedMicros: 5750,
      output: {
        tasks: [
          { result: [{ runtimeError: { message: "Page did not load" } }] },
        ],
      },
    })
    .mockResolvedValueOnce({
      run: "trn_ready",
      billedMicros: 5750,
      output: {
        tasks: [{ result: [{ categories: { performance: { score: 0.8 } } }] }],
      },
    });
  const research = researchTools(call);
  await expect(research.lookup(tool, input)).rejects.toThrow(
    "Page did not load",
  );
  await research.lookup(tool, input);
  expect(call).toHaveBeenCalledTimes(2);
  expect(research.usage.map(({ run }) => run)).toEqual([
    "trn_failed",
    "trn_ready",
  ]);
});
