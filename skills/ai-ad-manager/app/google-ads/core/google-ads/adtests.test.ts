import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adGroupWriteOffVerdict, adPauseVerdict, bestVariant, type AdGroupTest, type AdVariant } from "./adtests";
import { sampleClient } from "./test/fixtures";

function ad(id: string, over: Partial<AdVariant> = {}): AdVariant {
  return {
    adId: id, adGroupId: "g", adGroupName: "Lead scoring", status: "ENABLED",
    finalUrl: `https://www.example.com/${id}`, headline1: `H ${id}`, headlines: ["a", "b", "c"], descriptions: ["d", "e"],
    impressions: 1000, clicks: 20, cost: 0, conversions: 0, fallback: 0, ...over,
  };
}
function group(ads: AdVariant[], status = "ENABLED"): AdGroupTest {
  const totals = ads.reduce((t, a) => ({ cost: t.cost + a.cost, clicks: t.clicks + a.clicks, conversions: t.conversions + a.conversions, fallback: t.fallback + a.fallback }), { cost: 0, clicks: 0, conversions: 0, fallback: 0 });
  return { adGroupId: "g", adGroupName: "Lead scoring", status, ads, totals };
}

describe("adPauseVerdict", () => {
  const c = sampleClient();
  it("pauses a zero-conversion variant once a sibling proves the group converts", () => {
    const g = group([ad("A", { cost: 900, conversions: 2 }), ad("B", { cost: 800 }), ad("C", { cost: 300 })]);
    assert.equal(adPauseVerdict(c, g, "B").ok, true);
  });
  it("waits for the spend floor", () => {
    const g = group([ad("A", { cost: 900, conversions: 1 }), ad("C", { cost: 300 })]);
    assert.match(adPauseVerdict(c, g, "C").reason, /< \$750 floor/);
  });
  it("makes no call when nothing in the group has converted", () => {
    const g = group([ad("A", { cost: 2000 }), ad("B", { cost: 2000 })]);
    assert.equal(adPauseVerdict(c, g, "B").ok, false);
  });
  it("pauses on a 2x CPA gap only with 2+ conversions each", () => {
    const g = group([ad("A", { cost: 1000, conversions: 2 }), ad("B", { cost: 4000, conversions: 2 })]);
    assert.equal(adPauseVerdict(c, g, "B").ok, true);
    const thin = group([ad("A", { cost: 1000, conversions: 2 }), ad("B", { cost: 4000, conversions: 1 })]);
    assert.equal(adPauseVerdict(c, thin, "B").ok, false);
  });
  it("never pauses the last enabled ad", () => {
    const g = group([ad("A", { cost: 900, conversions: 3 }), ad("B", { cost: 5000, status: "PAUSED" })]);
    assert.match(adPauseVerdict(c, g, "A").reason, /last enabled/);
  });
});

describe("adGroupWriteOffVerdict", () => {
  const c = sampleClient();
  it("writes off a theme that spent the floor with nothing", () => {
    assert.equal(adGroupWriteOffVerdict(c, group([ad("A", { cost: 900 }), ad("B", { cost: 700 })]), 5).ok, true);
  });
  it("keeps a theme that produced a PLG signup", () => {
    assert.equal(adGroupWriteOffVerdict(c, group([ad("A", { cost: 2000, fallback: 1 })]), 5).ok, false);
  });
  it("never writes off the last enabled ad group", () => {
    assert.equal(adGroupWriteOffVerdict(c, group([ad("A", { cost: 3000 })]), 1).ok, false);
  });
});

describe("bestVariant", () => {
  it("prefers conversions, then PLG, then CPA", () => {
    const g = group([ad("A", { cost: 500, fallback: 2 }), ad("B", { cost: 900, conversions: 1 }), ad("C", { cost: 100 })]);
    assert.equal(bestVariant(g)?.adId, "B");
  });
});
