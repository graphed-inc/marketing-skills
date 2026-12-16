import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseBackfill, parseImpressionReport } from "../src/tam/ad-impressions";
import { linkedinCompanyUrl, merchantName, nonProdHost } from "../src/tam/export";
import { AD_PLAYS } from "../src/tam/plays";
import { parseFilters, filtersToParams } from "../src/tam/query";

describe("Primer export cleaning", () => {
  it("canonicalizes LinkedIn company URLs and blanks anything else", () => {
    assert.equal(linkedinCompanyUrl("http://www.linkedin.com/company/fixture-co"), "https://www.linkedin.com/company/fixture-co");
    assert.equal(linkedinCompanyUrl("https://ca.linkedin.com/company/1234567/about/?x=1"), "https://www.linkedin.com/company/1234567");
    assert.equal(linkedinCompanyUrl("http://www.linkedin.com/company/smith-&-jones"), "https://www.linkedin.com/company/smith-&-jones");
    assert.equal(linkedinCompanyUrl("https://www.linkedin.com/in/someone"), "");
    assert.equal(linkedinCompanyUrl(null), "");
  });
  it("falls back to the domain for a missing name and strips store tails", () => {
    assert.equal(merchantName(null, "collectibles.example"), "collectibles.example");
    assert.equal(merchantName("Rainfall™ | Official Site", "rainfall.example"), "Rainfall");
    assert.equal(merchantName("  Willow   Creek Fabrics ", "willowcreek.example"), "Willow Creek Fabrics");
    assert.equal(merchantName("Ridge Knives OFFICIAL SITE", "ridgeknives.example"), "Ridge Knives");
    assert.equal(merchantName("〖Join the #1 Network 〗for Strategic Partnerships", "partnerclub.example"), "partnerclub.example");
    assert.equal(merchantName("Found & Kept | Vintage Clothing", "foundandkept.example"), "Found & Kept");
    assert.equal(merchantName("J&K Labware", "jk-labs.example"), "J&K Labware");
    assert.equal(merchantName("Shop Premium Dog Food Online", "x.example"), "x.example");
  });
  it("drops staging / QA subdomains but not brands with those words", () => {
    assert.equal(nonProdHost("shop-qa.bigbooks.example"), true);
    assert.equal(nonProdHost("staging.brand.example"), true);
    assert.equal(nonProdHost("dev2.brand.example"), true);
    assert.equal(nonProdHost("test-kitchen.example"), false);
    assert.equal(nonProdHost("devlin.example"), false);
    assert.equal(nonProdHost("shop.brand.example"), false);
  });
});

describe("LinkedIn impressions parsing", () => {
  const inner = {
    results: [
      { headers: ["datetime", "company_localized_name", "company_domain", "linkedin_company_engagements_impressions"], rows: [["2026-11-05T00:00:00+05:30", "X", "x.com", 999]] },
      { headers: ["company_localized_name", "company_domain", "linkedin_company_engagements_impressions"], rows: [["Shop123", "https://www.shop123.example", 4], ["Dup", "http://shop123.example/about", 2], ["Bad", "not a domain", 5]] },
    ],
  };
  it("reads only the dateless group, normalizes and sums per domain", () => {
    const rows = parseImpressionReport(JSON.stringify({ result: "prefix " + JSON.stringify(inner) }));
    assert.deepEqual(rows, [{ name: "Shop123", domain: "shop123.example", impressions: 6 }]);
  });
  it("reads the backfill chunk file", () => {
    const w = parseBackfill(JSON.stringify({ chunks: [{ from: "2026-08-09", to: "2026-08-11", rows: [["A", "https://a.com/", 3]] }] }));
    assert.equal(w[0].rows[0].domain, "a.com");
  });
});

describe("Ad plays", () => {
  it("every ad play's filters round-trip through the URL parser", () => {
    for (const p of AD_PLAYS) {
      const r = parseFilters(filtersToParams(p.filters));
      assert.ok(r.ok, `${p.slug}: ${r.ok ? "" : r.error}`);
      assert.equal(p.primary, "primer");
    }
  });
});

describe("Ad plays against Postgres", () => {
  it("each play's SQL runs and the impression filters behave", async () => {
    const { freshDb } = await import("./helpers");
    const { countAccounts } = await import("../src/tam/query");
    const { ingestWindow, linkImpressions } = await import("../src/tam/ad-impressions");
    const { db, drop } = await freshDb("adplays");
    try {
      await db.insertInto("accounts").values([
        { domain: "seen.com", name: "Seen", tam_segment: "ecommerce", revenue_annual_usd: "6000000" },
        { domain: "fresh.com", name: "Fresh", tam_segment: "ecommerce", revenue_annual_usd: "6000000" },
      ] as never).execute();
      await ingestWindow(db, "linkedin", { from: "2026-11-01", to: "2026-11-03", rows: [{ name: "Seen", domain: "seen.com", impressions: 40 }] }, null);
      await linkImpressions(db);
      for (const p of AD_PLAYS) await countAccounts(db, p.filters);
      assert.equal(await countAccounts(db, { li_seen_days: 3650, li_impressions_min: 20 }), 1);
      assert.equal(await countAccounts(db, { li_seen_days: 3650, li_impressions_min: 41 }), 0);
      assert.equal(await countAccounts(db, { li_unseen_days: 3650 }), 1);
      assert.equal(await countAccounts(db, { never_visited: true, never_contacted: true }), 2);
    } finally {
      await drop();
    }
  });
});
