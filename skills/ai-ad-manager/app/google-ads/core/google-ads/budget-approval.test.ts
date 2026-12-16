import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sampleClient } from "./test/fixtures";
import { rebalanceBudgets } from "./writes";
import { changeState, describeChange } from "./changes";
import { campaignId } from "./types";

// Budget cuts apply on their own; any increase to Testers or Winners waits for
// human approval on the Changes tab.
function fakeAds(testing: number, winners: number) {
  const client = sampleClient();
  const t = campaignId(client, "testing")!;
  const w = campaignId(client, "winners")!;
  const mutates: unknown[][] = [];
  const ads = {
    search: async <T>() =>
      [
        { campaign: { id: t }, campaignBudget: { resourceName: "customers/1/campaignBudgets/11", amountMicros: String(testing * 1e6) } },
        { campaign: { id: w }, campaignBudget: { resourceName: "customers/1/campaignBudgets/22", amountMicros: String(winners * 1e6) } },
      ] as T[],
    mutate: async (ops: unknown[]) => {
      mutates.push(ops);
      return { resourceNames: ["customers/1/campaignBudgets/11", "customers/1/campaignBudgets/22"] };
    },
  };
  return { client, ads, mutates };
}

describe("rebalanceBudgets approval gate", () => {
  it("queues an increase instead of applying it", async () => {
    const { client, ads, mutates } = fakeAds(100, 100);
    client.budget.max_total_daily_budget = 1000;
    const r = await rebalanceBudgets(ads as never, client, { testingDaily: 95, winnersDaily: 105, dryRun: false });
    assert.equal(r.pendingApproval, true);
    assert.equal(r.applied, false);
    assert.equal(mutates.length, 0);
    assert.deepEqual(r.detail?.previous, { testingDaily: 100, winnersDaily: 100 });
  });

  it("applies a pure cut and records the previous amounts for undo", async () => {
    const { client, ads, mutates } = fakeAds(100, 100);
    const r = await rebalanceBudgets(ads as never, client, { testingDaily: 95, winnersDaily: 100, dryRun: false });
    assert.equal(r.applied, true);
    assert.equal(r.pendingApproval, undefined);
    assert.equal(mutates.length, 1);
    assert.deepEqual(r.detail?.previous, { testingDaily: 100, winnersDaily: 100 });
  });

  it("applies an approved increase even past the step limit and cap", async () => {
    const { client, ads, mutates } = fakeAds(100, 100);
    client.budget.max_total_daily_budget = 150;
    const r = await rebalanceBudgets(ads as never, client, { testingDaily: 100, winnersDaily: 200, dryRun: false, approved: true });
    assert.equal(r.applied, true);
    assert.equal(mutates.length, 1);
  });

  it("still refuses an unapproved move bigger than the daily step", async () => {
    const { client, ads } = fakeAds(100, 100);
    const r = await rebalanceBudgets(ads as never, client, { testingDaily: 50, winnersDaily: 100, dryRun: false });
    assert.equal(r.blocked, "budget_step");
  });
});

describe("change states", () => {
  const base = { id: "x", run_id: "r", input: {}, dry_run: false, reason: null, created_at: new Date(), review_status: null, resolved_at: null, undone_at: null, undo_result: null };
  it("hides refused attempts and shows applied / pending / undone", () => {
    assert.equal(changeState({ ...base, tool: "add_negative", result: { ok: false, blocked: "safeguard" } }), null);
    assert.equal(changeState({ ...base, tool: "add_negative", result: { ok: true, applied: true } }), "applied");
    assert.equal(changeState({ ...base, tool: "rebalance_budgets", result: { ok: true, pendingApproval: true }, review_status: "pending" }), "pending");
    assert.equal(changeState({ ...base, tool: "add_negative", result: { ok: true, applied: true }, undone_at: new Date() }), "undone");
    assert.equal(changeState({ ...base, tool: "add_negative", result: { ok: true, applied: false, error: "already exists" } }), null);
  });
  it("describes a negative in plain words", () => {
    const text = describeChange(sampleClient(), { ...base, tool: "add_negative", input: { term: "free template", matchType: "PHRASE", campaign: "testing" }, result: {} });
    assert.match(text, /Added negative `free template` \(phrase\)/);
  });
});

describe("protected negatives", () => {
  it("refuses to remove a negative another campaign owns", async () => {
    const { removeNegative } = await import("./writes");
    const { withWarehouseQuery } = await import("./warehouse");
    const client = sampleClient();
    client.protected_negatives = { terms: ["CRM Software"] };
    let mutated = false;
    const ads = {
      search: async () => [{ campaignCriterion: { resourceName: "customers/1/campaignCriteria/1~9", negative: true, keyword: { text: "crm software", matchType: "EXACT" } } }],
      mutate: async () => { mutated = true; return { resourceNames: [] }; },
    };
    const wh = async (q: string) =>
      q.includes("campaign_criterion_history")
        ? { columns: [], results: [{ criterion_id: "9", term: "crm software", match_type: "EXACT" }] }
        : { columns: [], results: [] };
    const { listKeywords } = await import("./keywords");
    const r = await withWarehouseQuery(wh, async () => {
      const neg = (await listKeywords(client, "testing", "negatives", ads as never)).negatives[0];
      return removeNegative(ads as never, client, { campaign: "testing", resourceName: neg.resourceName, dryRun: false });
    });
    assert.equal(r.blocked, "protected_negative");
    assert.equal(mutated, false);
  });
});
