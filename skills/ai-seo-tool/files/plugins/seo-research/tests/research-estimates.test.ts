import type { AppSql, WarehouseRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { backlinksInput, linkGapInput, settings } from "../inputs.js";
import { rankKeywordIdeas } from "../keywords.js";
import backlinkEstimate from "../queries/backlink-estimate.js";
import {
  backlinksEstimate,
  keywordResearchEstimate,
  linkGapEstimate,
  listRefreshEstimate,
} from "../setup-shared.js";
import { researchToolCost, researchTools } from "../tool-results.js";

it("quotes the observed 42 link-gap calls and the new five-set ceiling", () => {
  const large = linkGapEstimate(4, 1000);
  expect(large).toMatchObject({ typicalCalls: 42, maxCalls: 50 });
  expect(large.credits).toBeCloseTo(133.14, 2);
  expect(large.maxCredits).toBe(158.5);

  const { maxRows } = linkGapInput.parse({});
  expect(maxRows).toBe(200);
  expect(linkGapEstimate(4, maxRows)).toMatchObject({
    maxCalls: 10,
    maxCredits: 31.7,
  });
  expect(linkGapEstimate(1, maxRows).maxCalls).toBe(2);
  expect(linkGapInput.safeParse({ maxRows: 1001 }).success).toBe(false);
});

it("quotes backlink profile pages and fixed summary and history calls", () => {
  const { maxRows } = backlinksInput.parse({});
  expect(maxRows).toBe(200);
  expect(backlinksEstimate(4, maxRows)).toMatchObject({
    typicalCalls: 11,
    maxCalls: 15,
    credits: 31.79,
    maxCredits: 47.61,
  });
  const { billedMicros } = researchToolCost(
    "dataforseo:backlinks.backlinks.live",
    { limit: 100 },
    { run: "trn_page", output: {}, billedMicros: null },
  );
  expect(backlinksEstimate(4, maxRows).maxCredits).toBeCloseTo(
    (15 * billedMicros) / 10_000,
  );
  expect(backlinksInput.safeParse({ maxRows: 1001 }).success).toBe(false);
});

it("quotes the same distinct competitor sets the action will request", async () => {
  const sql: AppSql = async () => [];
  const context = {
    sql,
    settings: settings.parse({
      domain: "example.com",
      competitors: ["a.example", "b.example"],
    }),
  };
  expect(
    await backlinkEstimate.invoke({ kind: "link-gap" }, context),
  ).toMatchObject({
    maxRows: 200,
    maxCalls: 6,
  });
  expect(
    await backlinkEstimate.invoke(
      {
        kind: "link-gap",
        maxRows: 1000,
        competitors: ["a.example", "https://a.example", "example.com"],
      },
      context,
    ),
  ).toMatchObject({ maxRows: 1000, maxCalls: 10 });
});

it("quotes a full ideas page and suggestions page at 2.76 credits each", () => {
  expect(keywordResearchEstimate(100)).toMatchObject({
    ideasCredits: 2.76,
    suggestionsCredits: 2.76,
    credits: 11.615,
  });
  expect(keywordResearchEstimate(100).maxCredits).toBeGreaterThan(9.15);
});

it("stops paying once a full page yields fewer than 10% new domains", async () => {
  const requests: WarehouseRow[] = [];
  const research = researchTools(async (_tool, params) => {
    requests.push(params);
    const items = Array.from({ length: 100 }, (_, index) => ({
      domain: `referrer-${index + (params.offset === 100 ? 9 : 0)}.example`,
    }));
    return { output: { tasks: [{ result: [{ items }] }] } };
  });

  const rows = await research.dfsRows(
    "backlinks.referring_domains",
    { target: "example.com" },
    1000,
    100,
    (row: WarehouseRow) => [typeof row.domain === "string" ? row.domain : ""],
  );

  expect(requests.map(({ offset }) => offset)).toEqual([0, 100]);
  expect(rows).toHaveLength(200);
});

it("stops at a short page and never requests more than a partial cap page", async () => {
  const requests: WarehouseRow[] = [];
  const research = researchTools(async (_tool, params) => {
    requests.push(params);
    const items = Array.from(
      { length: Number(params.limit) - Number(params.offset === 100) },
      (_, index) => ({
        domain: `referrer-${Number(params.offset) + index}.example`,
      }),
    );
    return { output: { tasks: [{ result: [{ items }] }] } };
  });

  const domains = (row: WarehouseRow) => [String(row.domain)];
  expect(
    await research.dfsRows(
      "backlinks.referring_domains",
      {},
      200,
      100,
      domains,
    ),
  ).toHaveLength(199);
  expect(
    await research.dfsRows(
      "backlinks.referring_domains",
      {},
      105,
      100,
      domains,
    ),
  ).toHaveLength(104);
  expect(requests.map(({ offset, limit }) => [offset, limit])).toEqual([
    [0, 100],
    [100, 100],
    [100, 5],
  ]);
});

it("ranks topo ideas above generic map terms regardless of search volume", () => {
  const rows = [
    { keyword: "city bus map", volume: 2_000_000 },
    { keyword: "treasure map", volume: 300_000 },
    { keyword: "theme park map", volume: 40_000 },
    { keyword: "weather map", volume: 5_000 },
    { keyword: "contour map", volume: 900 },
    { keyword: "topographic map symbols", volume: 120 },
    { keyword: "printable topo map", volume: 30 },
    { keyword: "elevation chart", volume: 10 },
    { keyword: "geography posters", volume: 5 },
  ];
  const ranked = rankKeywordIdeas(
    rows,
    "printable topo map",
    "Posters for geography classrooms",
  );
  expect(ranked[0]?.row.keyword).toBe("printable topo map");
  expect(
    ranked.filter(({ relevant }) => relevant).map(({ row }) => row.keyword),
  ).toEqual([
    "printable topo map",
    "topographic map symbols",
    "contour map",
    "elevation chart",
    "geography posters",
  ]);
  expect(ranked).toHaveLength(rows.length);
});

it("keeps paid backlink rows and reports the failed offset", async () => {
  const research = researchTools(async (_tool, { offset }) => {
    if (offset === 100)
      throw new Error("Provider result is no longer available");
    const items = Array.from({ length: 100 }, (_, index) => ({
      domain: `referrer-${index}.example`,
    }));
    return { output: { tasks: [{ result: [{ items, total_count: 200 }] }] } };
  });
  const rows = await research.dfsRows(
    "backlinks.referring_domains",
    { target: "example.com" },
    200,
    100,
  );
  expect(rows).toHaveLength(100);
  expect(research.warnings).toEqual([
    {
      tool: "backlinks.referring_domains",
      input: { target: "example.com", limit: 100, offset: 100 },
      message: "Provider result is no longer available",
    },
  ]);
  expect(() => research.requireResults()).not.toThrow();
});

it("prices refreshes per batch using the observed keyword overview rate", () => {
  expect(listRefreshEstimate(100).credits).toBe(2.691);
  expect(listRefreshEstimate(166).credits).toBe(4.9363);
});
