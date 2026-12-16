import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { growthReasons, type GrowthInput } from "../src/tam/store-refresh";

const NOW = Date.parse("2026-11-20T00:00:00Z");
const base: GrowthInput = { visits: null, prevVisits: null, plan: null, planChangedAt: null, platform: null, prevPlatform: null, tags: [] };

describe("growthReasons", () => {
  it("is empty for a quiet store", () => assert.deepEqual(growthReasons(base, NOW), []));

  it("flags traffic growth >= 30% with the 5,000 visits floor", () => {
    assert.deepEqual(growthReasons({ ...base, visits: 14500, prevVisits: 10000, prevDays: 42 }, NOW), ["Traffic +45% in 6 wks"]);
    assert.deepEqual(growthReasons({ ...base, visits: 13000, prevVisits: 10000, prevDays: 42 }, NOW), ["Traffic +30% in 6 wks"]);
    assert.deepEqual(growthReasons({ ...base, visits: 12900, prevVisits: 10000 }, NOW), []);
    assert.deepEqual(growthReasons({ ...base, visits: 4900, prevVisits: 2000 }, NOW), []); // under the floor
    assert.deepEqual(growthReasons({ ...base, visits: 5000, prevVisits: 2000 }, NOW).length, 1);
    assert.deepEqual(growthReasons({ ...base, visits: 50000, prevVisits: null }, NOW), []);
  });

  it("flags a Plus upgrade only within 90 days", () => {
    assert.deepEqual(growthReasons({ ...base, plan: "Shopify Plus", planChangedAt: "2026-10-05" }, NOW), ["Moved to Shopify Plus Oct 2026"]);
    assert.deepEqual(growthReasons({ ...base, plan: "Shopify Plus", planChangedAt: "2026-08-25" }, NOW), ["Moved to Shopify Plus Aug 2026"]);
    assert.deepEqual(growthReasons({ ...base, plan: "Shopify Plus", planChangedAt: "2026-08-01" }, NOW), []);
    assert.deepEqual(growthReasons({ ...base, plan: "Basic", planChangedAt: "2026-10-05" }, NOW), []);
    assert.deepEqual(growthReasons({ ...base, plan: "Shopify Plus", planChangedAt: null }, NOW), []);
  });

  it("flags re-platforming, ignoring custom/unknown and case", () => {
    assert.deepEqual(growthReasons({ ...base, platform: "shopify", prevPlatform: "woocommerce" }, NOW), ["Moved to Shopify from WooCommerce"]);
    assert.deepEqual(growthReasons({ ...base, platform: "Shopify", prevPlatform: "shopify" }, NOW), []);
    assert.deepEqual(growthReasons({ ...base, platform: "shopify", prevPlatform: "custom" }, NOW), []);
    assert.deepEqual(growthReasons({ ...base, platform: "custom", prevPlatform: "shopify" }, NOW), []);
    assert.deepEqual(growthReasons({ ...base, platform: "shopify", prevPlatform: null }, NOW), []);
    assert.deepEqual(growthReasons({ ...base, platform: "shopify", prevPlatform: "" }, NOW), []);
  });

  it("flags trending tags and orders strongest first", () => {
    assert.deepEqual(growthReasons({ ...base, tags: ["Fashion", "Trending on TikTok"] }, NOW), ["Trending on TikTok"]);
    const all = growthReasons({ ...base, visits: 20000, prevVisits: 10000, prevDays: 35, plan: "Shopify Plus", planChangedAt: "2026-11-01", platform: "shopify", prevPlatform: "bigcommerce", tags: ["trending"] }, NOW);
    assert.deepEqual(all, ["Traffic +100% in 5 wks", "Moved to Shopify Plus Nov 2026", "Moved to Shopify from BigCommerce", "trending"]);
  });
});
