import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalTool, lostToolRow, resolveRenewal, rollupAccount, rollupLost, snippet, type Extract, type LostStored } from "../src/tam/call-intel";
import { picklistReason } from "../src/tam/call-taxonomy";
import { moneyBucket, normalizeLinkedin } from "../src/tam/money-titles";
import { breakoutReasons } from "../src/tam/store-signals";
import { nextRenewalInfo, whyNow } from "../src/tam/why-now";
import { setCompanyConfigForTest } from "../src/tam/company";

setCompanyConfigForTest({
  name: "OurCo", site: "https://ourco.com", domains: ["ourco.com"], one_liner: "OurCo sells software.", category: "the job",
  competitors: [
    { key: "rivalco", name: "RivalCo", domains: ["rivalco.com"], aliases: ["rival co", "rivlco"] },
    { key: "otherco", name: "OtherCo", domains: ["otherco.io"] },
    { key: "thirdco", name: "ThirdCo", domains: ["thirdco.com"] },
  ],
  alternatives: [{ key: "agency", name: "An agency" }],
  buyer_titles: ["VP Marketing", "Head of Growth", "CMO", "Director of Marketing"],
});

const at = (d: string) => Date.parse(`${d}T12:00:00Z`);
const ex = (p: Partial<Extract>): Extract => ({ about_prospect: true, tools: [], renewal: null, pains: [], pain_tags: [], trigger: null, quote: null, ...p });
const lostEx = (p: Partial<LostStored>): LostStored => ({ real_reason: "other", lost_to: null, detail: null, evidence: "picklist", revisit: null, revisit_when: null, confidence: "low", rep: null, ...p });

test("stated renewal month resolves to the next such month after the call", () => {
  assert.equal(resolveRenewal({ month: 1 }, at("2026-10-30")), "2027-01-01");
  assert.equal(resolveRenewal({ month: 12, day: 15 }, at("2026-10-30")), "2026-12-15");
  assert.equal(resolveRenewal({ month: 3, year: 2026 }, at("2026-10-30")), "2026-03-01");
  assert.equal(resolveRenewal(null, at("2026-10-30")), null);
});

test("rollup: current tool, later 'left' clears it, evaluating and stated renewal", () => {
  const now = at("2026-11-06");
  const r = rollupAccount([
    { at: at("2026-03-01"), r: ex({ tools: [{ tool: "thirdco", relation: "using" }] }) },
    { at: at("2026-10-30"), r: ex({ tools: [{ tool: "rivalco", relation: "using" }, { tool: "otherco", relation: "evaluating" }, { tool: "other", other_name: "NicheTool", relation: "evaluating" }], renewal: { month: 1 }, pains: ["service"], trigger: "RivalCo renewal in January", quote: "price is the main motivation" }) },
  ], now);
  assert.equal(r.tool, "rivalco");
  assert.equal(r.renewal, "2027-01-01");
  assert.equal(r.basis, "stated");
  assert.deepEqual(r.evaluating.sort(), ["nichetool", "otherco"]);
  assert.equal(r.quote, "price is the main motivation");

  const left = rollupAccount([
    { at: at("2025-06-01"), r: ex({ tools: [{ tool: "rivalco", relation: "using" }] }) },
    { at: at("2026-01-01"), r: ex({ tools: [{ tool: "rivalco", relation: "left" }] }) },
  ], now);
  assert.equal(left.tool, null);
  assert.equal(left.renewal, null);
});

test("rollup: tool without a stated date → estimated anchor at the call; non-prospect notes ignored", () => {
  const r = rollupAccount([
    { at: at("2025-12-10"), r: ex({ tools: [{ tool: "otherco", relation: "chose" }] }) },
    { at: at("2026-05-01"), r: { ...ex({ tools: [{ tool: "thirdco", relation: "using" }] }), about_prospect: false } },
  ]);
  assert.equal(r.tool, "otherco");
  assert.equal(r.renewal, "2025-12-10");
  assert.equal(r.basis, "estimated");
  const info = nextRenewalInfo({ call_tool: r.tool, call_renewal: r.renewal, call_renewal_basis: r.basis }, at("2026-11-06"));
  assert.equal(info?.date.toISOString().slice(0, 10), "2026-12-10");
  assert.equal(info?.estimated, true);
});

test("renewal: rep date and stated call date beat the anniversary; manual has none", () => {
  const now = at("2026-11-06");
  assert.equal(nextRenewalInfo({ crm_lost_to: "manual", crm_lost_at: "2026-01-01" }, now), null);
  const stated = nextRenewalInfo({ crm_lost_to: "rivalco", crm_lost_at: "2025-02-01", call_tool: "rivalco", call_renewal: "2027-01-01", call_renewal_basis: "stated" }, now);
  assert.equal(stated?.date.toISOString().slice(0, 10), "2027-01-01");
  assert.equal(stated?.estimated, false);
  const lost = nextRenewalInfo({ crm_lost_to: "rivalco", crm_lost_at: "2025-12-01" }, now);
  assert.equal(lost?.date.toISOString().slice(0, 10), "2026-12-01");
});

test("why-now: money hire replaces the undated sheet flag; champion and breakout tags", () => {
  const now = at("2026-11-06");
  const tags = whyNow({ money_hire_title: "VP Marketing", money_hire_start: "2026-09-01", sig_new_leader: true, champion_name: "Sam Lee", champion_from: "Northwind Co", store_breakout: ["$4.2M est. sales", "Trending on TikTok"] }, now);
  const keys = tags.map((t) => t.key);
  assert.ok(keys.includes("money_hire"));
  assert.ok(!keys.includes("new_leader"));
  assert.ok(keys.includes("champion"));
  assert.equal(tags.find((t) => t.key === "breakout")?.label, "$4.2M est. sales · Trending on TikTok");
});

test("money titles: buckets and exclusions", () => {
  assert.equal(moneyBucket("VP, Marketing"), "vp_marketing");
  assert.equal(moneyBucket("Marketing VP"), "vp_marketing");
  assert.equal(moneyBucket("Head of Growth & Retention"), "head_growth");
  assert.equal(moneyBucket("Chief Marketing Officer"), "cmo");
  assert.equal(moneyBucket("Director of Marketing"), "director_marketing");
  assert.equal(moneyBucket("Assistant to the VP Marketing"), null);
  assert.equal(moneyBucket("Fractional CMO"), null);
  assert.equal(moneyBucket("Founder & Head of Growth"), null);
  assert.equal(moneyBucket("Software Engineer"), null);
  assert.equal(moneyBucket(null), null);
  assert.equal(normalizeLinkedin("http://linkedin.com/in/Jane-Doe/?trk=x"), "https://www.linkedin.com/in/jane-doe");
});

test("store breakout reasons", () => {
  const now = at("2026-11-06");
  const base = { annualUsd: null, visits: null, createdAt: null, plan: null, planChangedAt: null, tags: [], followersMax: null, state: "Active" };
  assert.deepEqual(breakoutReasons({ ...base, annualUsd: 4_200_000, createdAt: "2024-01-01" }, now), ["$4.2M est. sales"]);
  assert.deepEqual(breakoutReasons({ ...base, annualUsd: 1_800_000, createdAt: "2026-03-01" }, now), ["$1.8M in its first year"]);
  assert.deepEqual(breakoutReasons({ ...base, plan: "Shopify Plus", planChangedAt: "2026-05-22", tags: ["Trending on TikTok"], followersMax: 12_000, instagram: 80_000 }, now),
    ["Moved to Shopify Plus May 2026", "Trending on TikTok", "80K followers"]);
  assert.deepEqual(breakoutReasons({ ...base, annualUsd: 1_200_000, createdAt: "2024-01-01", growth: { pct: 0.45, days: 35 } }, now), ["Traffic +45% in 5 wks"]);
  assert.deepEqual(breakoutReasons({ ...base, annualUsd: 1_200_000, createdAt: "2024-01-01" }, now), []);
});

test("snippet keeps the head and keyword windows under the cap", () => {
  const filler = "lorem ipsum ".repeat(800);
  const s = snippet(`Title: Acme demo. ${filler} they renew RivalCo in January ${filler}`, 1500);
  assert.ok(s.startsWith("Title: Acme demo."));
  assert.ok(s.includes("renew RivalCo in January"));
  assert.ok(s.length <= 1500);
});

test("loosely spelled vendor names map to our slugs", () => {
  assert.equal(canonicalTool("Rival Co"), "rivalco");
  assert.equal(canonicalTool("RivalCo Inc."), "rivalco");
  assert.equal(canonicalTool("rivlco"), "rivalco");
  assert.equal(canonicalTool("their agency"), "agency");
  assert.equal(canonicalTool("spreadsheets"), "manual");
  assert.equal(canonicalTool("NicheTool"), "nichetool");
});

test("audience-led store tag", () => {
  const tags = whyNow({ tam_segment: "ecommerce", revenue_annual_usd: "1157147", instagram_followers: "5492233", store_breakout: ["5.5M followers"] });
  assert.equal(tags.find((t) => t.key === "audience")?.label, "5.5M followers on ~$1.2M est. sales");
  assert.ok(!tags.some((t) => t.key === "breakout"));
  assert.ok(!whyNow({ tam_segment: "ecommerce", revenue_annual_usd: "20000000", instagram_followers: "300000" }).some((t) => t.key === "audience"));
});

test("picklist → reason: first recognized value, test/duplicate ignored, unknown text = other", () => {
  assert.deepEqual(picklistReason("No response / went dark;Timing"), { rep: "No response / went dark", reason: "went_dark" });
  assert.deepEqual(picklistReason("Doesn’t see value"), { rep: "Doesn’t see value", reason: "no_value" });
  assert.equal(picklistReason("Test / internal")?.reason, null);
  assert.equal(picklistReason("Something new")?.reason, "other");
  assert.equal(picklistReason(null), undefined);
});

test("lost rollup: latest deal wins, differs compares reason groups, revisit resolves from the loss date", () => {
  const l = rollupLost([
    { at: at("2025-06-01"), r: lostEx({ real_reason: "price", rep: "Pricing concern" }) },
    { at: at("2026-03-23"), r: lostEx({ real_reason: "renewed_incumbent", lost_to: "rivalco", rep: "Timing", evidence: "call", detail: "RivalCo renewal came first", revisit: { month: 2 } }) },
  ])!;
  assert.equal(l.reason, "renewed_incumbent");
  assert.equal(l.differs, true);
  assert.equal(l.revisit, "2027-02-01");
  assert.equal(l.at, "2026-03-23");
  // "Staying with competitor" and "chose a competitor" are the same group, so not a difference.
  assert.equal(rollupLost([{ at: at("2026-01-01"), r: lostEx({ real_reason: "chose_competitor", rep: "Staying with competitor / Use competitor" }) }])!.differs, false);
  assert.equal(rollupLost([{ at: at("2026-01-01"), r: lostEx({ real_reason: "went_dark", rep: null }) }])!.differs, null);
  assert.equal(rollupLost([]), null);
});

test("lost deal → tool row: competitor, in-house and agency become 'chose'; other reasons don't", () => {
  assert.deepEqual(lostToolRow(lostEx({ real_reason: "chose_competitor", lost_to: "OtherCo" }))?.tools, [{ tool: "otherco", relation: "chose" }]);
  assert.deepEqual(lostToolRow(lostEx({ real_reason: "in_house" }))?.tools, [{ tool: "manual", relation: "chose" }]);
  assert.deepEqual(lostToolRow(lostEx({ real_reason: "agency_or_firm" }))?.tools, [{ tool: "agency", relation: "chose" }]);
  assert.equal(lostToolRow(lostEx({ real_reason: "chose_competitor", lost_to: "UnknownVendor" })), null);
  assert.equal(lostToolRow(lostEx({ real_reason: "timing", lost_to: "rivalco" })), null);
  // A lost-deal tool row sets the tool and the estimated renewal anchor, but not the call date or pains.
  const r = rollupAccount([
    { at: at("2026-02-01"), r: ex({ pains: ["slow support"], pain_tags: ["support", "cost"] }) },
    { at: at("2026-03-23"), r: lostToolRow(lostEx({ real_reason: "renewed_incumbent", lost_to: "rivalco" }))!, fromLost: true },
  ], at("2026-11-09"));
  assert.equal(r.tool, "rivalco");
  assert.equal(r.renewal, "2026-03-23");
  assert.equal(r.lastAt, "2026-02-01");
  assert.deepEqual(r.painTags, ["support", "cost"]);
  // Renewed RivalCo "until March": the come-back date is the stated renewal.
  const renewed = rollupAccount([{ at: at("2026-10-20"), r: lostToolRow(lostEx({ real_reason: "renewed_incumbent", lost_to: "rivalco", revisit: { year: 2027, month: 3 } }))!, fromLost: true }]);
  assert.equal(renewed.renewal, "2027-03-01");
  assert.equal(renewed.basis, "stated");
});

test("pain tags: most-mentioned first, then most recent", () => {
  const r = rollupAccount([
    { at: at("2026-01-01"), r: ex({ pain_tags: ["cost", "manual_work"] }) },
    { at: at("2026-05-01"), r: ex({ pain_tags: ["cost", "reporting"] }) },
  ]);
  assert.deepEqual(r.painTags, ["cost", "reporting", "manual_work"]);
});
