import { TEST_COMPANY } from "./setup";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { company, setCompanyConfigForTest, type ProofConfig } from "../src/tam/company";
import { proofFor, proofStories } from "../src/tam/proof";

// Neutral fixture stories, so the matching rules are tested apart from any real company's proof list.
const STORIES: ProofConfig[] = [
  { key: "northpeak", name: "Northpeak", domain: "northpeak.example", url: "https://example.com/customers/northpeak", line: "Northpeak left RivalCo and cut reporting time in half.", segment: "ecommerce", subsegments: ["Beauty & Personal Care", "Supplements & Nutrition"], revenue_usd: 1_850_000, left_tool: "rivalco", pains: ["manual_work", "reporting"], case_study: true },
  { key: "lumen", name: "Lumen Jewelry", domain: "lumenjewelry.example", url: "https://example.com/customers/lumen", line: "Lumen Jewelry moved off an agency and raised ROAS.", segment: "ecommerce", subsegments: ["Jewelry", "Apparel & Accessories"], revenue_usd: 34_700_000, left_tool: "agency", pains: ["results", "cost"], case_study: true },
  { key: "tidewater", name: "Tidewater", domain: "tidewater.example", url: "https://example.com/customers/tidewater", line: "Tidewater sees every channel in one report.", segment: "ecommerce", subsegments: ["Sports & Outdoors"], revenue_usd: 21_000_000, pains: ["reporting", "data_quality"], case_study: true },
  { key: "fieldnote", name: "Fieldnote", domain: "fieldnote.example", url: "https://example.com/customers/fieldnote", line: "Fieldnote left OtherCo for a team that answers.", segment: "saas", subsegments: [], revenue_usd: null, left_tool: "otherco", pains: ["support", "reporting"], case_study: true },
  { key: "barkly", name: "Barkly", domain: "barkly.example", url: "https://example.com", line: "Barkly, a pet brand, runs its marketing on us.", segment: "ecommerce", subsegments: ["Pet"], revenue_usd: 8_500_000, pains: [], case_study: false },
];

before(() => setCompanyConfigForTest({ ...company(), proof: STORIES }));
after(() => setCompanyConfigForTest(TEST_COMPANY));

test("stories come from the company config", () => {
  assert.deepEqual(proofStories().map((s) => s.key), STORIES.map((s) => s.key));
  assert.equal(proofStories()[0].leftTool, "rivalco");
});
test("same tool beats same sub-segment", () => {
  assert.equal(proofFor({ tam_segment: "ecommerce", ecom_subsegment: "Pet", tool: "rivalco", revenue_annual_usd: 3e6 })?.key, "northpeak");
});
test("sub-segment match picks the closest case study", () => {
  assert.equal(proofFor({ tam_segment: "ecommerce", ecom_subsegment: "Jewelry", revenue_annual_usd: 30e6 })?.key, "lumen");
  assert.equal(proofFor({ tam_segment: "ecommerce", ecom_subsegment: "Pet", revenue_annual_usd: 9e6 })?.key, "barkly");
});
test("pains steer the story", () => {
  assert.equal(proofFor({ tam_segment: "ecommerce", ecom_subsegment: "Toys & Hobbies", call_pain_tags: ["results", "cost"] })?.key, "lumen");
});
test("SaaS on a competitor gets that competitor's switch story", () => {
  assert.equal(proofFor({ tam_segment: "saas", tool: "otherco" })?.key, "fieldnote");
});
test("never their own story; nothing when only the segment matches", () => {
  assert.notEqual(proofFor({ domain: "lumenjewelry.example", tam_segment: "ecommerce", ecom_subsegment: "Jewelry" })?.key, "lumen");
  assert.equal(proofFor({ tam_segment: "ecommerce", ecom_subsegment: "Auto Parts" }), null);
});
