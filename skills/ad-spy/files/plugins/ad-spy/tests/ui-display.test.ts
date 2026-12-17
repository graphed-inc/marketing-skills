import { expect, it } from "vitest";
import { applyMetaDefaults, encodedCompetitors, parseMetaPageId } from "../app/utils/as-setup.js";
import { matchMetaPages } from "../meta-matches.js";
import {
  estimateText,
  gapLevel,
  safeHttpUrl,
} from "../app/utils/as-display.js";

it("keeps AI-only, tool-only, and combined estimates", () => {
  expect(estimateText({ credits: 16.1778, toolCredits: 14.9178, aiCredits: 1.26, maxCredits: 50.5386 })).toBe(
    "≈ 16.18 credits (≈ 1.26 for AI, estimated) · up to 50.54 credits",
  );
  expect(estimateText({ credits: 0.035, toolCredits: 0, aiCredits: 0.035, maxCredits: 0.0526 })).toBe(
    "≈ 0.04 credits for AI (estimated)",
  );
  expect(estimateText({ credits: 0.4324, toolCredits: 0.4324, aiCredits: 0, maxCredits: 0.4324 })).toBe("≈ 0.43 credits");
});

it("opens only absolute HTTP links without credentials", () => {
  expect(safeHttpUrl("https://example.com/a")).toBe("https://example.com/a");
  for (const value of [
    "//example.com",
    "javascript:alert(1)",
    "https://me:secret@example.com",
    "/a",
    null,
  ])
    expect(safeHttpUrl(value)).toBeUndefined();
});

it("gives gap scores labeled levels at the legend thresholds", () => {
  expect([0, 0.01, 0.2, 0.5, 1].map(gapLevel)).toEqual([
    "none",
    "low",
    "medium",
    "high",
    "high",
  ]);
});

it("validates encoded competitor edits and accepts only two to six distinct names and domains", () => {
  const trade = { name: "Trade", domain: "trade.example" };
  const atlas = { name: "Atlas", domain: "atlas.example" };
  expect(
    encodedCompetitors.safeParse(JSON.stringify([trade, atlas])).success,
  ).toBe(true);
  for (const value of [
    "{",
    JSON.stringify([trade]),
    JSON.stringify([trade, { ...atlas, domain: trade.domain }]),
  ])
    expect(encodedCompetitors.safeParse(value).success).toBe(false);
});

it("ranks normalized exact and verified near matches while keeping skip for weak matches", () => {
  const company = { name: "Moss Den", domain: "mossden.example" };
  const options = [
    { id: "noise", name: "Mossy", verified: true },
    { id: "weak", name: "Moss Clothing", verified: true },
    { id: "near", name: "Moss Den Europe", verified: true },
    { id: "exact", name: "Moss-Den" },
    { id: "verified", name: "MOSS DEN", verified: true },
  ];
  expect(matchMetaPages(company, options)).toEqual({
    defaultPageId: "verified",
    candidates: [options[4], options[3], options[2], options[1]],
    advertiserPages: [],
  });
  expect(matchMetaPages(company, options.slice(0, 4)).defaultPageId).toBe("exact");
  expect(matchMetaPages(company, options.slice(0, 3)).defaultPageId).toBe("near");
  expect(matchMetaPages(company, options.slice(0, 2)).defaultPageId).toBeUndefined();

  const manual = { ...company, metaPageId: "manual" };
  const result = { candidates: [{
    competitor: company, meta: options, google: [], errors: [], linkedinCompany: company.name,
  }] };
  expect(applyMetaDefaults([company], result)).toEqual([{ ...company, metaPageId: "verified" }]);
  expect(applyMetaDefaults([manual], result)).toEqual([manual]);
});

it("suggests advertiser pages from competitor domains and preselects only exact landing hosts", () => {
  const company = { name: "Acme", domain: "acme.com" };
  const ads = [
    { id: "1", name: "Parent Co", urls: ["https://shop.acme.com/products"], copy: [] },
    { id: "1", name: "Parent Co", urls: ["https://www.acme.com/offer"], copy: [] },
    { id: "2", name: "Retailer", urls: ["https://shop.acme.com"], copy: [] },
    { id: "3", name: "Distributor", urls: ["https://parent.com"], copy: ["Shop at acme.com."] },
    { id: "4", name: "Lookalike", urls: ["https://acme.com.other.com"], copy: ["notacme.com"] },
    { id: "5", name: "Acme", urls: ["https://acme.com"], copy: [] },
  ];
  expect(matchMetaPages(company, [], ads)).toMatchObject({
    advertiserPages: [
      { id: "1", name: "Parent Co", exactDomain: true },
      { id: "2", name: "Retailer", exactDomain: false },
      { id: "3", name: "Distributor", exactDomain: false },
    ],
  });
});

it("accepts a numeric Meta page ID or an Ad Library URL for that page", () => {
  expect(parseMetaPageId(" 123 ")).toBe("123");
  expect(parseMetaPageId("https://www.facebook.com/ads/library/?active_status=all&view_all_page_id=456")).toBe("456");
  expect(parseMetaPageId("https://www.facebook.com/ads/library/?id=456")).toBeUndefined();
  expect(parseMetaPageId("https://facebook.com.lookalike.com/ads/library/?view_all_page_id=456")).toBeUndefined();
});
