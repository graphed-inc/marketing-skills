import type { WarehouseRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { rankedKeywords } from "../keywords.js";
import { researchTools } from "../tool-results.js";

it("filters ranked keywords at DataForSEO and paginates beyond the first thousand", async () => {
  const requests: WarehouseRow[] = [];
  const item = {
    keyword_data: { keyword: "soil", keyword_info: { search_volume: 50 } },
    ranked_serp_element: { serp_item: { rank_group: 1 } },
  };
  const research = researchTools(async (_tool, params) => {
    requests.push(params);
    const offset = typeof params.offset === "number" ? params.offset : 0;
    const limit = typeof params.limit === "number" ? params.limit : 0;
    return {
      output: {
        tasks: [
          {
            result: [
              {
                total_count: 1_010,
                items: Array.from(
                  {
                    length: Math.min(limit, 1_010 - offset),
                  },
                  () => item,
                ),
              },
            ],
          },
        ],
      },
    };
  });
  const market = { location: 2840 as const, language: "en" as const };
  const result = await rankedKeywords(research, "example.test", market, 2, 50);
  expect(requests[0]).toMatchObject({
    limit: 650,
    offset: 0,
    filters: [["keyword_data.keyword_info.search_volume", ">=", 50]],
  });
  expect(requests.map(({ offset, limit }) => [offset, limit])).toEqual([
    [0, 650],
    [650, 350],
    [1000, 650],
  ]);
  expect(result.keywords).toHaveLength(1_010);
});

it("stops at the exact total even when the final page is full", async () => {
  const requests: WarehouseRow[] = [];
  const research = researchTools(async (_tool, params) => {
    requests.push(params);
    return {
      output: {
        tasks: [
          {
            result: [
              {
                total_count: 1000,
                items: Array.from({ length: Number(params.limit) }, () => ({})),
              },
            ],
          },
        ],
      },
    };
  });
  const result = await rankedKeywords(
    research,
    "example.test",
    { location: 2840, language: "en" },
    2,
  );
  expect(requests.map(({ offset, limit }) => [offset, limit])).toEqual([
    [0, 650],
    [650, 350],
  ]);
  expect(result.total).toBe(1000);
});
