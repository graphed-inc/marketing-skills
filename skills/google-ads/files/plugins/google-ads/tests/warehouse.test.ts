import type {
  QueryTools,
  WarehouseRow,
  WarehouseValue,
} from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { listCampaignBudgets, listEnabledAdGroups } from "../account-state.js";
import { listKeywords } from "../keywords.js";
import { getScoreboard } from "../scoreboard.js";
import { listSearchTerms } from "../search-terms.js";
import { settings } from "../settings-shared.js";
import { listSources, sourceReader } from "../warehouse.js";

const config = settings.parse({
  customerId: "9",
  campaigns: { testing: "1", winners: "2", brand: "3" },
  warehouseSchema: "google_ads_test",
});
type Request = { sql: string; params?: Record<string, WarehouseValue> };
function fakeWarehouse(
  respond: (request: Request) => WarehouseRow[],
  extra: [string, string][] = [],
) {
  const requests: Request[] = [];
  const columns = [
    ["campaign_stats", "date"],
    ["campaign_stats", "_fivetran_synced"],
    ["campaign_history", "id"],
    ["search_term_keyword_stats", "search_term"],
    ["ad_group_history", "id"],
    ["ad_group_criterion_history", "id"],
    ...extra,
  ];
  const warehouse: QueryTools["warehouse"] = {
    async query(request) {
      requests.push(request);
      return {
        columns: [],
        rows: request.sql.includes("information_schema")
          ? columns.map(([table_name, column_name]) => ({
              table_schema: config.warehouseSchema,
              table_name,
              column_name,
            }))
          : respond(request),
      };
    },
  };
  return { warehouse, requests };
}

it("discovers the required tables and assembles scoreboard CPA and lag from daily points", async () => {
  const today = new Date().toISOString();
  const day = today.slice(0, 10);
  const { warehouse } = fakeWarehouse(({ sql }) => {
    if (sql.includes("max_d")) return [{ max_d: day, last_synced: today }];
    if (sql.includes("campaign_history"))
      return [{ campaign_id: "1", name: "Testing" }];
    return [
      {
        campaign_id: "1",
        day,
        spend: 200,
        clicks: 4,
        impressions: 30,
        conversions: 2,
      },
    ];
  });
  expect(await listSources(warehouse)).toEqual([
    { schema: config.warehouseSchema, ready: true, missing: [] },
  ]);
  const board = await getScoreboard(
    await sourceReader(warehouse, config.warehouseSchema),
    config,
  );
  expect(board.scoreboard).toEqual([
    {
      campaign: "testing",
      campaignId: "1",
      name: "Testing",
      spend: 200,
      conversions: 2,
      cpa: 100,
      impressions: 30,
      clicks: 4,
    },
  ]);
  expect(board.trend).toEqual([{ day, spend: 200, conversions: 2 }]);
  expect(board.lagHours).toBeLessThan(1);
});

it("binds the search window, pagination, and user values independently of SQL", async () => {
  const search = "a' OR true";
  const { warehouse, requests } = fakeWarehouse(() => [
    {
      term: search,
      campaign_id: "1",
      ad_group_id: "11",
      group_name: "Atlas",
      spend: 60,
      conversions: 0,
      impressions: 900,
      clicks: 20,
    },
  ]);
  const rows = await listSearchTerms(
    await sourceReader(warehouse, config.warehouseSchema),
    config,
    {
      campaign: "testing",
      search,
      start: "2026-09-01",
      end: "2026-09-21",
      limit: 21,
      offset: 20,
    },
  );
  expect(requests.at(-1)?.sql).not.toContain(search);
  expect(requests.at(-1)?.params).toMatchObject({
    search,
    ids: ["1"],
    limit: 21,
    offset: 20,
  });
  expect(rows).toEqual([
    {
      term: search,
      campaign: "testing",
      campaignId: "1",
      adGroupId: "11",
      adGroupName: "Atlas",
      spend: 60,
      conversions: 0,
      impressions: 900,
      clicks: 20,
      cpa: null,
      classification: "unclassified",
    },
  ]);
});

it("uses warehouse criterion history and treats an unsynced optional negative table as empty", async () => {
  const { warehouse, requests } = fakeWarehouse(() => [
    {
      campaign_id: "1",
      group_id: "11",
      group_name: "Atlas",
      term: "marketing analytics",
      match_type: "PHRASE",
      status: "ENABLED",
      negative: 0,
    },
    {
      campaign_id: "1",
      group_id: "11",
      group_name: "Atlas",
      term: "free template",
      match_type: "EXACT",
      status: "ENABLED",
      negative: true,
    },
  ]);
  const rows = await listKeywords(
    await sourceReader(warehouse, config.warehouseSchema),
    config,
  );
  expect(
    rows.map(({ term, matchType, negative }) => ({
      term,
      matchType,
      negative,
    })),
  ).toEqual([
    { term: "marketing analytics", matchType: "PHRASE", negative: false },
    { term: "free template", matchType: "EXACT", negative: true },
  ]);
  expect(requests).toHaveLength(2);
  expect(requests.at(-1)?.params).toEqual({ ids: ["1", "2"] });
});

it("reads only active group and budget records, with no live fallback", async () => {
  const { warehouse, requests } = fakeWarehouse(
    ({ sql }) =>
      sql.includes("campaign_budget_history")
        ? [{ campaign_id: "1", budget_id: "13", amount_micros: 45_500_000 }]
        : [{ campaign_id: "2", group_id: "11", name: "Atlas" }],
    [["campaign_budget_history", "campaign_id"]],
  );
  const source = await sourceReader(warehouse, config.warehouseSchema);
  expect(await listCampaignBudgets(source)).toEqual([
    { campaignId: "1", budgetId: "13", daily: 45.5 },
  ]);
  expect(await listEnabledAdGroups(source, config)).toEqual([
    { campaignId: "2", adGroupId: "11", adGroup: "Atlas" },
  ]);
  expect(requests.at(-1)?.sql).toContain("upper(status) = 'ENABLED'");
});
