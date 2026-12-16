import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { termVerdict } from "./program";
import { sampleClient } from "./test/fixtures";

const s = (over: Partial<{ impressions: number; clicks: number; cost: number; conversions: number; plg: number }> = {}) =>
  ({ impressions: 100, clicks: 5, cost: 0, conversions: 0, plg: 0, ...over });

describe("termVerdict", () => {
  const c = sampleClient();
  const none = new Set<string>();
  it("marks terms already exact-matched in Winners", () => {
    assert.equal(termVerdict(c, s({ conversions: 2, cost: 10 }), new Set(["crm api"]), "CRM  API").kind, "promoted");
  });
  it("is promotion-ready at the conversion floor and under the CPA bar", () => {
    const cost = c.thresholds.target_cpa * c.thresholds.min_conversions;
    assert.equal(termVerdict(c, s({ conversions: c.thresholds.min_conversions, cost }), none, "x").kind, "promote");
  });
  it("converting above the CPA bar is watched, not promoted", () => {
    const v = termVerdict(c, s({ conversions: 1, cost: c.thresholds.target_cpa * 3 }), none, "x");
    assert.equal(v.kind, "watch");
  });
  it("PLG signups beat the waste floor", () => {
    assert.equal(termVerdict(c, s({ plg: 1, cost: c.thresholds.waste_min_spend * 4 }), none, "x").kind, "plg");
  });
  it("zero-conversion spend past the floor is a negative candidate", () => {
    assert.equal(termVerdict(c, s({ cost: c.thresholds.waste_min_spend }), none, "x").kind, "waste");
  });
  it("reports progress toward the waste floor", () => {
    const v = termVerdict(c, s({ cost: c.thresholds.waste_min_spend / 2 }), none, "x");
    assert.equal(v.kind, "watch");
    assert.equal(v.kind === "watch" && v.progress, 0.5);
  });
});
