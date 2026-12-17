import type { QueryTools, WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { normKey } from "../brand-guard.js";
import { guardProposal } from "../proposals.js";
import { collectReview, planReview } from "../review.js";
import { settings } from "../settings-shared.js";

const config = settings.parse({
  customerId: "10",
  warehouseSchema: "google_ads_fixture",
  campaigns: { testing: "1", winners: "2", brand: "3" },
});
const { targetCpa, wasteMinSpend } = config.thresholds;
type Row = { term: string; group: string; spend: number; conversions: number };

/** Answers search-term reads as the warehouse would: grouped, then limited. */
function fakeTools(stats: Row[]): QueryTools {
  const unexpected = () => {
    throw new Error("Unexpected query tool");
  };
  const searchTerms = (
    sql: string,
    params: Record<string, WarehouseValue> = {},
  ) => {
    const byGroup = /GROUP BY[^)]*ad_group_id/.test(sql);
    const wanted = Array.isArray(params.terms) ? params.terms : undefined;
    const rows = new Map<string, Row>();
    for (const row of stats) {
      if (wanted && !wanted.includes(normKey(row.term))) continue;
      const key = byGroup ? `${row.term}|${row.group}` : normKey(row.term);
      const total = rows.get(key);
      rows.set(key, {
        ...row,
        spend: row.spend + (total?.spend ?? 0),
        conversions: row.conversions + (total?.conversions ?? 0),
      });
    }
    return [...rows.values()]
      .sort((a, b) => b.spend - a.spend)
      .slice(0, sql.includes("LIMIT") ? Number(params.limit) : undefined)
      .map(({ group, ...row }) => ({
        ...row,
        campaign_id: "1",
        ad_group_id: byGroup ? group : null,
      }));
  };
  return {
    fetch: Object.assign(unexpected, { public: unexpected }),
    estimate: unexpected,
    catalog: unexpected,
    llm: { estimate: unexpected },
    connections: unexpected,
    warehouse: {
      query: async ({ sql, params }) => {
        const now = new Date().toISOString();
        const rows = sql.includes("information_schema")
          ? ["campaign_stats", "search_term_keyword_stats"].map(
              (table_name) => ({
                table_schema: config.warehouseSchema,
                table_name,
                column_name: "_fivetran_synced",
              }),
            )
          : sql.includes("max_d")
            ? [{ max_d: now.slice(0, 10), last_synced: now }]
            : sql.includes("search_term_keyword_stats")
              ? searchTerms(sql, params)
              : ["1", "2"].map((campaign_id) => ({
                  campaign_id,
                  day: now.slice(0, 10),
                }));
        return { columns: [], rows };
      },
    },
  };
}
// Enough bigger rows to push a small one past the review's limit.
const filler = Array.from({ length: 250 }, (_, index) => ({
  term: `filler ${index}`,
  group: "a",
  spend: 5000 - index,
  conversions: 0,
}));
const verdict = (term: string, kind: string) => ({ term, kind, confidence: 1 });

it("keeps a term that converted in an ad group too small to be listed", async () => {
  const term = "free reports";
  const tools = fakeTools([
    ...filler,
    { term, group: "a", spend: 9000, conversions: 0 },
    { term: "Free  Reports", group: "b", spend: 1, conversions: 2 },
  ]);
  const data = await collectReview(config, tools);
  const { drafts } = planReview(config, data, [verdict(term, "irrelevant")]);
  expect(drafts).toEqual([]);
});

it("counts waste spread over several ad groups, and shows the total", async () => {
  const term = "free reports";
  const spend = wasteMinSpend * 0.6;
  const tools = fakeTools(
    ["a", "b"].map((group) => ({ term, group, spend, conversions: 0 })),
  );
  const data = await collectReview(config, tools);
  expect(data.candidates).toEqual([term]);
  const { drafts } = planReview(config, data, [verdict(term, "irrelevant")]);
  expect(drafts).toMatchObject([
    {
      kind: "negative",
      evidence: { spend: spend * 2, conversions: 0, scope: "campaign" },
    },
  ]);
});

it("promotes on the campaign's CPA, not one ad group's", async () => {
  const term = "marketing analytics";
  const tools = fakeTools([
    { term, group: "a", spend: targetCpa / 2, conversions: 1 },
    { term, group: "b", spend: targetCpa * 3, conversions: 0 },
  ]);
  const data = await collectReview(config, tools);
  const { drafts } = planReview(config, data, [verdict(term, "relevant")]);
  expect(drafts).toEqual([]);
});

it("checks an approved term when applying, however small it is", async () => {
  const term = "free reports";
  const tools = fakeTools([
    ...filler,
    { term: "Free Reports", group: "b", spend: 1, conversions: 2 },
  ]);
  const { overview, terms } = await collectReview(config, tools, [term]);
  expect(
    guardProposal(
      config,
      {
        kind: "negative",
        campaignId: "1",
        campaign: "Testing",
        term,
        matchType: "EXACT",
      },
      { overview, terms, lagHours: 1, negatives: 0, budgets: 0 },
    ),
  ).toBe("converting_term");
});
