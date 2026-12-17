import { expect, it } from "vitest";
import { containsNamePhrase } from "../brand-guard.js";
import { classify } from "../classify.js";
import type { Proposal, SearchTerm } from "../domain-shared.js";
import { assertNameList, keepNameShaped } from "../name-list-shared.js";
import { catalogKeywords } from "../research.js";
import { planReview } from "../review.js";
import { settings } from "../settings-shared.js";
import { approvedCsv } from "../ui-shared.js";

const config = settings.parse({
  customerId: "12",
  campaigns: { brand: "3", testing: "1", winners: "2" },
  brandTerms: ["Acme"],
  competitorNames: ["Quill AI"],
  blockedTerms: ["Lanternly"],
});
it("matches brand phrases at token boundaries and protects named competitors", () => {
  expect(containsNamePhrase("Luminance", ["Luma"])).toBe(false);
  expect(containsNamePhrase("Luma2 editor", ["Luma"])).toBe(true);
  expect(containsNamePhrase("Quill-AI generator", ["Quill AI"])).toBe(true);
  expect(classify(config, "lanternly analytics")).toBe("brand");
  expect(
    classify(config, "Acme", [], {
      term: "Acme",
      confidence: 1,
      kind: "relevant",
    }),
  ).toBe("brand");
});

it("rejects prose denylist entries and preserves company names that resemble sentences", () => {
  expect(() =>
    assertNameList(["Never bid on Lanternly"], "blocked_terms"),
  ).toThrow();
  expect(
    keepNameShaped(
      [" Not Just Pots ", "", "please avoid Lanternly"],
      "competitor_names",
    ),
  ).toEqual({
    kept: ["Not Just Pots"],
    dropped: ["please avoid Lanternly"],
  });
});

it("creates daily proposals only for classified waste and eligible Testing conversions", () => {
  const base: SearchTerm = {
    term: "",
    campaign: "testing",
    campaignId: "1",
    adGroupId: "99",
    adGroupName: "Discovery",
    spend: 70,
    cpa: null,
    conversions: 0,
    clicks: 5,
    impressions: 90,
    classification: "unclassified",
  };
  const data = {
    overview: {
      scoreboard: [],
      trend: [],
      lagHours: 2,
      start: "2026-11-01",
      end: "2026-11-30",
      health: ["1", "2"].map((campaignId) => ({
        campaignId,
        name: campaignId,
        recent: 100,
        baseline: 100,
        status: "healthy" as const,
      })),
    },
    terms: [
      { ...base, term: "free reports" },
      { ...base, term: "marketing analytics", cpa: 70, conversions: 1 },
      { ...base, term: "acme free" },
      { ...base, term: "ambiguous purchase", cpa: 70, conversions: 1 },
    ],
    keywords: [],
    groups: [],
    campaignBudgets: [],
    winners: [],
    candidates: ["free reports", "marketing analytics", "ambiguous purchase"],
  };
  const verdicts = [
    { term: "free reports", kind: "irrelevant", confidence: 0.99 },
    { term: "marketing analytics", kind: "relevant", confidence: 0.99 },
    { term: "ambiguous purchase", kind: "relevant", confidence: 0.2 },
  ];
  expect(
    planReview(config, data, verdicts).drafts.map(({ kind }) => kind),
  ).toEqual(["negative", "promote"]);
  expect(
    planReview(
      config,
      { ...data, overview: { ...data.overview, lagHours: 13 } },
      verdicts,
    ).drafts,
  ).toEqual([]);
});

it("does not propose a keyword for export that Winners or Testing already settles", () => {
  expect(config.creative).toBeFalsy();
  const term = "marketing analytics";
  const health = ["1", "2"].map((campaignId) => ({
    campaignId,
    name: campaignId,
    recent: 100,
    baseline: 100,
    status: "healthy" as const,
  }));
  const keyword = {
    campaign: "",
    adGroupId: "9",
    adGroupName: "Discovery",
    status: "ENABLED",
    term,
    matchType: "EXACT",
    negative: false,
  };
  const plan = (keywords: Parameters<typeof planReview>[1]["keywords"]) =>
    planReview(
      config,
      {
        overview: {
          scoreboard: [],
          trend: [],
          lagHours: 2,
          start: "2026-11-01",
          end: "2026-11-30",
          health,
        },
        terms: [
          {
            term,
            campaign: "testing",
            campaignId: "1",
            adGroupId: "99",
            adGroupName: "Discovery",
            spend: 70,
            clicks: 10,
            impressions: 100,
            conversions: 1,
            cpa: 70,
            classification: "unclassified",
          },
        ],
        keywords,
        groups: [],
        campaignBudgets: [],
        winners: [],
        candidates: [term],
      },
      [{ term, kind: "relevant", confidence: 0.99 }],
    ).drafts.map(({ kind }) => kind);
  expect(plan([])).toEqual(["promote"]);
  expect(plan([{ ...keyword, campaignId: "2" }])).toEqual([]);
  expect(plan([{ ...keyword, campaignId: "1", negative: true }])).toEqual([]);
});

it("filters catalog results by volume, word count and brand", () => {
  expect(
    catalogKeywords(
      {
        tasks: [
          {
            result: [
              { keyword: "analytics", search_volume: 1000 },
              { keyword: "Acme analytics", search_volume: 300 },
              { keyword: "analytics rare software", search_volume: 3 },
              { keyword: "marketing analytics software", search_volume: 100 },
              { keyword: "marketing analytics software", search_volume: 120 },
            ],
          },
        ],
      },
      config,
      "example.com",
    ),
  ).toEqual([{ term: "marketing analytics software", volume: 120 }]);
});

it("exports only approved proposals with explicit Editor negative scope and budget rows", () => {
  const rows: Proposal[] = [
    {
      id: "1",
      kind: "negative",
      status: "approved",
      guard: null,
      evidence: { scope: "campaign" },
      reason: "",
      change: {
        kind: "negative",
        campaignId: "1",
        campaign: "Testing, Inc",
        term: 'unwanted "demo"',
        matchType: "EXACT",
      },
    },
    {
      id: "2",
      kind: "budget",
      status: "approved",
      guard: null,
      evidence: {},
      reason: "",
      change: {
        kind: "budget",
        campaignId: "1",
        campaign: "Testing",
        budgetId: "12",
        nextDaily: 45,
        counter: {
          campaignId: "2",
          campaign: "Winners",
          budgetId: "34",
          nextDaily: 155,
        },
      },
    },
    {
      id: "3",
      kind: "negative",
      status: "rejected",
      guard: null,
      evidence: { scope: "campaign" },
      reason: "",
      change: {
        kind: "negative",
        campaignId: "1",
        campaign: "Testing",
        term: "unapproved",
        matchType: "EXACT",
      },
    },
  ];
  const result = approvedCsv(rows);
  expect(result).toContain(
    '"Testing, Inc",,"unwanted ""demo""",Negative exact,Add negative,,,Campaign negative',
  );
  expect(result).toContain("Testing,,,,Set budget,45");
  expect(result).toContain("Winners,,,,Set budget,155");
  expect(result).not.toContain("unapproved");
});
