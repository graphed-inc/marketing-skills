import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sampleClient } from "./test/fixtures";
import { withWarehouseQuery } from "./warehouse";
import { parseBlockedTerms } from "./brand-guard";
import {
  RSA_MAX_HEADLINES,
  addNegative,
  pauseAdGroup,
  promoteSearchTerm,
  rebalanceBudgets,
  rsaHeadlineAssets,
} from "./writes";

function rsaHeadlineTexts(operations: unknown[]): string[] {
  const texts: string[] = [];
  for (const op of operations) {
    if (!op || typeof op !== "object") continue;
    if (!("adGroupAdOperation" in op)) continue;
    const adOp = op.adGroupAdOperation;
    if (!adOp || typeof adOp !== "object" || !("create" in adOp)) continue;
    const created = adOp.create;
    if (!created || typeof created !== "object" || !("ad" in created)) continue;
    const ad = created.ad;
    if (!ad || typeof ad !== "object" || !("responsiveSearchAd" in ad)) continue;
    const rsa = ad.responsiveSearchAd;
    if (!rsa || typeof rsa !== "object" || !("headlines" in rsa)) continue;
    const headlines = rsa.headlines;
    if (!Array.isArray(headlines)) continue;
    for (const row of headlines) {
      if (!row || typeof row !== "object" || !("text" in row)) continue;
      if (typeof row.text === "string") texts.push(row.text);
    }
  }
  return texts;
}

function warehouseForPromote(term: string) {
  return async (query: string) => {
    if (query.includes("max(toDate(date))")) {
      return { columns: [], results: [{ max_d: "2026-09-18" }] };
    }
    if (query.includes("search_term AS term")) {
      return {
        columns: [],
        results: [
          {
            term,
            campaign_id: "1",
            ad_group_id: "10",
            spend: 50,
            clicks: 10,
            impressions: 100,
            conversions: 2,
          },
        ],
      };
    }
    return { columns: [], results: [] };
  };
}

describe("rsaHeadlineAssets", () => {
  it("dedupes, pins the first, and caps at the Ads RSA limit", () => {
    const pool = Array.from({ length: 20 }, (_, index) => `Headline ${index + 1}`);
    const headlines = rsaHeadlineAssets(["Brand", "Brand", ...pool]);
    assert.equal(headlines.length, RSA_MAX_HEADLINES);
    assert.equal(headlines[0]?.pinnedField, "HEADLINE_1");
    assert.equal(headlines[0]?.text, "Brand");
    assert.equal(new Set(headlines.map((row) => row.text.toLowerCase())).size, 15);
  });
});

describe("promoteSearchTerm brand guard", () => {
  it("refuses a competitor brand before mutate", async () => {
    let mutated = 0;
    const ads = {
      search: async () => [],
      mutate: async () => {
        mutated += 1;
        return { resourceNames: ["x"] };
      },
    };
    const result = await withWarehouseQuery(
      warehouseForPromote("kling image to video"),
      () =>
        promoteSearchTerm(ads, sampleClient(), {
          term: "kling image to video",
          dryRun: true,
          loadBlocked: async () => [],
          judge: async () => ({
            kind: "competitor_brand",
            confidence: 0.95,
            reason: "Kling is a competitor",
          }),
        }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.blocked, "competitor_brand");
    assert.equal(result.applied, false);
    assert.equal(mutated, 0);
  });

  it("safe_copy mutates without putting the competitor term in headlines", async () => {
    let operations: unknown[] = [];
    const ads = {
      search: async () => [],
      mutate: async (ops: unknown[]) => {
        operations = ops;
        return { resourceNames: ["x"] };
      },
    };
    const client = sampleClient({
      promotion: {
        ...sampleClient().promotion,
        competitor_policy: "safe_copy",
      },
    });
    const result = await withWarehouseQuery(
      warehouseForPromote("runway gen"),
      () =>
        promoteSearchTerm(ads, client, {
          term: "runway gen",
          dryRun: true,
          loadBlocked: async () => [],
          judge: async () => ({
            kind: "competitor_brand",
            confidence: 0.9,
            reason: "Runway",
          }),
        }),
    );
    assert.equal(result.ok, true);
    const headlines = rsaHeadlineTexts(operations);
    assert.ok(headlines.length >= 3);
    assert.equal(
      headlines.some((text) => text.toLowerCase().includes("runway")),
      false,
    );
    assert.equal(headlines[0], "Graphed");
  });

  it("pins a generic term as headline 1", async () => {
    let operations: unknown[] = [];
    const ads = {
      search: async () => [],
      mutate: async (ops: unknown[]) => {
        operations = ops;
        return { resourceNames: ["x"] };
      },
    };
    const result = await withWarehouseQuery(
      warehouseForPromote("ai analytics dashboard"),
      () =>
        promoteSearchTerm(ads, sampleClient(), {
          term: "ai analytics dashboard",
          dryRun: true,
          loadBlocked: async () => [],
          judge: async () => ({
            kind: "generic",
            confidence: 0.9,
            reason: "category",
          }),
        }),
    );
    assert.equal(result.ok, true);
    const headlines = rsaHeadlineTexts(operations);
    assert.equal(headlines[0], "ai analytics dashboard");
  });

  it("omits a low-confidence generic term from headlines but still mutates", async () => {
    let operations: unknown[] = [];
    const ads = {
      search: async () => [],
      mutate: async (ops: unknown[]) => {
        operations = ops;
        return { resourceNames: ["x"] };
      },
    };
    const result = await withWarehouseQuery(
      warehouseForPromote("maybe a brand maybe not"),
      () =>
        promoteSearchTerm(ads, sampleClient(), {
          term: "maybe a brand maybe not",
          dryRun: true,
          loadBlocked: async () => [],
          judge: async () => ({
            kind: "generic",
            confidence: 0.3,
            reason: "unsure",
          }),
        }),
    );
    assert.equal(result.ok, true);
    const headlines = rsaHeadlineTexts(operations);
    assert.equal(headlines[0], "Graphed");
    assert.equal(
      headlines.some((text) => text.toLowerCase().includes("maybe")),
      false,
    );
  });

  it("refuses when blocked_terms memory cannot be read", async () => {
    let mutated = 0;
    const ads = {
      search: async () => [],
      mutate: async () => {
        mutated += 1;
        return { resourceNames: ["x"] };
      },
    };
    const result = await withWarehouseQuery(
      warehouseForPromote("ai analytics dashboard"),
      () =>
        promoteSearchTerm(ads, sampleClient(), {
          term: "ai analytics dashboard",
          dryRun: true,
          loadBlocked: async () => {
            throw new Error("memory down");
          },
          judge: async () => ({
            kind: "generic",
            confidence: 0.9,
            reason: "category",
          }),
        }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.blocked, "blocked_terms_unreadable");
    assert.equal(mutated, 0);
  });

  it("refuses when blocked_terms JSON is structurally invalid", async () => {
    const ads = {
      search: async () => [],
      mutate: async () => ({ resourceNames: ["x"] }),
    };
    const result = await withWarehouseQuery(
      warehouseForPromote("ai analytics dashboard"),
      () =>
        promoteSearchTerm(ads, sampleClient(), {
          term: "ai analytics dashboard",
          dryRun: true,
          loadBlocked: async () => parseBlockedTerms('{"blocked":["runway"]}'),
          judge: async () => ({
            kind: "generic",
            confidence: 0.9,
            reason: "category",
          }),
        }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.blocked, "blocked_terms_invalid");
  });
});

/** Winners (campaign 2) has ad groups 20 and 21. Only 20 has a keyword. */
async function winnersWarehouse(query: string) {
  if (query.includes("c.negative = 0")) {
    return {
      columns: [],
      results: [
        { ad_group_id: "20", ad_group_name: "A", term: "ai analytics" },
      ],
    };
  }
  if (query.includes("upper(status) = 'ENABLED'")) {
    assert.ok(query.includes("toString(campaign_id) = '2'"));
    return {
      columns: [],
      results: [
        { ad_group_id: "20", status: "ENABLED" },
        { ad_group_id: "21", status: "ENABLED" },
      ],
    };
  }
  return { columns: [], results: [] };
}

function fakeAds(budgets: Record<string, number> = {}) {
  const mutations: unknown[][] = [];
  return {
    mutations,
    search: async <T>(): Promise<T[]> =>
      Object.entries(budgets).map(([id, daily]) => ({
        campaign: { id },
        campaignBudget: {
          resourceName: `customers/8751573727/campaignBudgets/${id}`,
          amountMicros: String(daily * 1_000_000),
        },
      })) as T[],
    mutate: async (operations: unknown[]) => {
      mutations.push(operations);
      return { resourceNames: ["x"] };
    },
  };
}

describe("pauseAdGroup", () => {
  it("refuses an ad group outside Winners before mutate", async () => {
    const ads = fakeAds();
    const result = await withWarehouseQuery(winnersWarehouse, () =>
      pauseAdGroup(ads, sampleClient(), { adGroupId: "999", dryRun: false }),
    );
    assert.equal(result.blocked, "not_in_campaign");
    assert.equal(ads.mutations.length, 0);
  });

  it("pauses an enabled Winners ad group", async () => {
    const ads = fakeAds();
    const result = await withWarehouseQuery(winnersWarehouse, () =>
      pauseAdGroup(ads, sampleClient(), { adGroupId: "20", dryRun: false }),
    );
    assert.equal(result.applied, true);
    assert.equal(ads.mutations.length, 1);
  });
});

describe("addNegative on Winners", () => {
  const add = (adGroupId: string, matchType: "EXACT" | "PHRASE") => {
    const ads = fakeAds();
    return withWarehouseQuery(winnersWarehouse, () =>
      addNegative(ads, sampleClient(), {
        campaign: "winners",
        scope: "ad_group",
        adGroupId,
        term: "free template",
        matchType,
        dryRun: false,
      }),
    ).then((result) => ({ result, mutations: ads.mutations.length }));
  };

  it("refuses an ad group outside Winners", async () => {
    const { result, mutations } = await add("999", "EXACT");
    assert.equal(result.blocked, "not_in_campaign");
    assert.equal(mutations, 0);
  });

  it("refuses PHRASE", async () => {
    const { result, mutations } = await add("20", "PHRASE");
    assert.equal(result.blocked, "invalid_scope");
    assert.equal(mutations, 0);
  });

  it("accepts EXACT, with or without keywords in the group", async () => {
    assert.equal((await add("20", "EXACT")).result.applied, true);
    assert.equal((await add("21", "EXACT")).result.applied, true);
  });
});

describe("rebalanceBudgets", () => {
  const rebalance = async (testingDaily: number, winnersDaily: number) => {
    const ads = fakeAds({ "1": 100, "2": 400, "3": 50 });
    const result = await rebalanceBudgets(ads, sampleClient(), {
      testingDaily,
      winnersDaily,
      dryRun: false,
    });
    return { result, mutations: ads.mutations.length };
  };

  it("refuses to raise the combined total, even under the cap", async () => {
    const { result, mutations } = await rebalance(105, 420);
    assert.equal(result.blocked, "budget_increase");
    assert.equal(mutations, 0);
  });

  it("moves money between campaigns and allows cuts", async () => {
    assert.equal((await rebalance(90, 410)).result.applied, true);
    assert.equal((await rebalance(95, 380)).result.applied, true);
  });
});
