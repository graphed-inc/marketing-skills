import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listCampaignBudgets } from "./account-state";

describe("listCampaignBudgets", () => {
  it("reads budgets live and drops campaigns without one", async () => {
    let gaql = "";
    const ads = {
      search: async <T>(query: string): Promise<T[]> => {
        gaql = query;
        return [
          {
            campaign: { id: "1" },
            campaignBudget: {
              resourceName: "customers/8751573727/campaignBudgets/10",
              amountMicros: "2000000",
            },
          },
          { campaign: { id: "2" } },
        ] as T[];
      },
    };

    const rows = await listCampaignBudgets(["1", "2"], ads);

    assert.match(gaql, /campaign\.id IN \(1, 2\)/);
    assert.deepEqual(rows, [
      {
        campaignId: "1",
        daily: 2,
        resourceName: "customers/8751573727/campaignBudgets/10",
      },
    ]);
  });

  it("does not call Ads when no campaign is asked for", async () => {
    let called = false;
    const rows = await listCampaignBudgets([], {
      search: async <T>(): Promise<T[]> => {
        called = true;
        return [];
      },
    });
    assert.equal(called, false);
    assert.deepEqual(rows, []);
  });
});
