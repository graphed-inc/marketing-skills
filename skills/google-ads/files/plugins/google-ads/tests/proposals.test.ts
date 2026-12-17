import { expect, it } from "vitest";
import { unavailableWriter } from "../ads-writer.js";
import { buildMutate, guardProposal } from "../proposals.js";
import { settings } from "../settings-shared.js";
import { transition } from "../setup-shared.js";
import { quoteSource } from "../warehouse.js";
import {
  judgmentRepair,
  judgmentRequest,
  parseJudgments,
} from "../classify.js";
import { reviewEstimate } from "../estimate.js";

const config = settings.parse({
  customerId: "123",
  campaigns: { testing: "1", winners: "2", brand: "3" },
});
const change = {
  kind: "negative",
  campaignId: "1",
  campaign: "Testing",
  term: "free templates",
  matchType: "EXACT",
} as const;

it("produces the skill's campaign criterion mutate payload and uses a no-I/O writer", async () => {
  const payload = buildMutate(config, change);
  expect(payload).toEqual({
    mutateOperations: [
      {
        campaignCriterionOperation: {
          create: {
            campaign: "customers/123/campaigns/1",
            negative: true,
            keyword: { text: "free templates", matchType: "EXACT" },
          },
        },
      },
    ],
    validateOnly: false,
  });
  await expect(unavailableWriter.apply(payload)).resolves.toEqual({
    ok: false,
    reason: "platform",
  });
});

it("blocks Brand first and enforces daily negative caps", () => {
  expect(
    guardProposal(
      config,
      { ...change, campaignId: "3" },
      { lagHours: 1, negatives: 0, budgets: 0 },
    ),
  ).toBe("brand_protection");
  expect(
    guardProposal(config, change, {
      lagHours: 1,
      negatives: config.caps.negatives,
      budgets: 0,
    }),
  ).toBe("negative_cap");
});

it("only quotes discovered Google Ads schemas", () => {
  expect(quoteSource("google_ads_demo", ["google_ads_demo"])).toBe(
    "`google_ads_demo`",
  );
  expect(() => quoteSource("google_ads_other", ["google_ads_demo"])).toThrow();
  expect(() => quoteSource("google_ads_a`", ["google_ads_a`"])).toThrow();
});

it("validates model verdicts against candidate terms", () => {
  expect(
    parseJudgments(
      [{ term: "one", kind: "irrelevant", confidence: 0.98 }],
      ["one"],
    ),
  ).toHaveLength(1);
  expect(
    parseJudgments(
      [{ term: "other", kind: "irrelevant", confidence: 0.98 }],
      ["one"],
    ),
  ).toEqual([]);
  expect(
    parseJudgments(
      [{ term: "one", kind: "irrelevant", confidence: 5 }],
      ["one"],
    ),
  ).toEqual([]);
});

it("advances setup one step at a time", () => {
  expect(transition("account", "account")).toBe("campaigns");
  expect(() => transition("account", "keywords")).toThrow();
});

it("quotes AI only when requested", () => {
  expect(reviewEstimate(false).credits).toBe(0);
  expect(reviewEstimate(true)).toMatchObject({
    credits: 0.1833,
    maxCredits: 0.552,
  });
});

it("blocks budget increases, oversized shifts, and shared Brand budgets", () => {
  const budget = {
    kind: "budget",
    campaignId: "1",
    campaign: "Testing",
    budgetId: "11",
    nextDaily: 90,
    counter: {
      campaignId: "2",
      campaign: "Winners",
      budgetId: "22",
      nextDaily: 210,
    },
  } as const;
  const state = {
    lagHours: 1,
    negatives: 0,
    budgets: 0,
    campaignBudgets: [
      { campaignId: "1", budgetId: "11", daily: 100 },
      { campaignId: "2", budgetId: "22", daily: 200 },
      { campaignId: "3", budgetId: "33", daily: 40 },
    ],
  };
  expect(guardProposal(config, budget, state)).toBeNull();
  expect(guardProposal(config, { ...budget, nextDaily: 91 }, state)).toBe(
    "budget_cap",
  );
  expect(guardProposal(config, { ...budget, nextDaily: 89 }, state)).toBe(
    "budget_step",
  );
  expect(guardProposal(config, budget, { ...state, budgets: 1 })).toBe(
    "budget_move_cap",
  );
  expect(
    guardProposal(config, budget, {
      ...state,
      campaignBudgets: state.campaignBudgets.concat({
        campaignId: "3",
        budgetId: "11",
        daily: 40,
      }),
    }),
  ).toBe("invalid_scope");
});

it("preserves the last enabled Winners group", () => {
  const group = { campaignId: "2", adGroupId: "22", adGroup: "High intent" };
  expect(
    guardProposal(
      config,
      { ...group, kind: "pause", campaign: "Winners" },
      {
        lagHours: 1,
        negatives: 0,
        budgets: 0,
        groups: [group],
      },
    ),
  ).toBe("last_winners_group");
});

it("accepts only the structured verdict array", () => {
  const verdict = { term: "one", kind: "irrelevant", confidence: 0.98 };
  expect(parseJudgments([verdict], ["one"])).toEqual([verdict]);
  expect(parseJudgments({ one: { kind: "brand" } }, ["one"])).toEqual([]);
});

it("keeps valid verdicts and targets failed rows only when their terms are known", () => {
  const valid = { term: "one", kind: "relevant", confidence: 0.98 };
  const invalid = { term: "two", kind: "brand", confidence: 5 };
  const plan = judgmentRepair([valid, invalid], ["one", "two"]);
  expect(plan).toMatchObject({
    keep: [valid],
    terms: ["two"],
    json: [invalid],
  });
  expect(judgmentRepair([valid, { kind: "brand" }], ["one", "two"])).toBeNull();
});

it("states the classification types and allowed outcomes in the model prompt", () => {
  const request = judgmentRequest(config, ["term"]);
  expect(request.messages[0]?.content).toContain("Rate confidence from 0 to 1");
});
