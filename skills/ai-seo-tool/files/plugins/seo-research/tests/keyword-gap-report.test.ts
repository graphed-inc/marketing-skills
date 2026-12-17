import { expect, it } from "vitest";
import type { SeoRow } from "../app/utils/seo-data.js";
import { keywordGapReport } from "../app/utils/keyword-gap-report.js";

it("shapes saved gaps into sorted scalar metrics, safe ranking links, and barriers", () => {
  const data: SeoRow = {
    competitors: ["rival.test", "other.test"],
    shortlist: [
      {
        keyword: "clay pots",
        volume: 20,
        kd: 5,
        intent: "commercial",
        gap: "weak",
        yourPosition: 15,
        yourUrl: "https://own.test/pots",
        barrier: { minimum: 0, median: 2 },
        competitors: {
          "rival.test": { position: 3, url: "https://rival.test/pots" },
          "legacy.test": { position: 5, url: "javascript:alert(1)" },
        },
      },
      {
        keyword: "plant stands",
        volume: 50,
        difficulty: 30,
        gap: "missing",
        intent: { main: "informational" },
      },
      { keyword: "missing volume", kd: 8 },
      { keyword: {} },
    ],
  };
  const report = keywordGapReport(data, "volume");
  expect(report.domains).toEqual(["rival.test", "other.test", "legacy.test"]);
  expect(report.rows.map(({ keyword }) => keyword)).toEqual([
    "plant stands",
    "clay pots",
    "missing volume",
  ]);
  expect(report.rows[0]).toMatchObject({
    kd: 30,
    gap: "missing",
    yourPosition: null,
    intent: null,
    barrier: { minimum: null, median: null },
  });
  expect(report.rows[1]).toMatchObject({
    gap: "weak",
    yourPosition: 15,
    yourUrl: "https://own.test/pots",
    barrier: { minimum: 0, median: 2 },
    rankings: {
      "rival.test": { position: 3, url: "https://rival.test/pots" },
      "legacy.test": { position: 5, url: null },
    },
  });
  expect(
    keywordGapReport(data, "kd").rows.map(({ keyword }) => keyword),
  ).toEqual(["clay pots", "missing volume", "plant stands"]);
  expect(keywordGapReport({}, "volume")).toEqual({
    domains: [],
    rows: [],
    hiddenCount: 0,
  });
});

it("hides brand, merch, and profile rows by default and restores them on request", () => {
  const rival = "shop.fernlineapparel.co.uk";
  const ranked = (keyword: string, path: string) => ({
    keyword,
    competitors: { [rival]: { position: 2, url: `https://${rival}${path}` } },
  });
  const shortlist = [
    { keyword: "Fernline Apparel" },
    { keyword: "fernline garden gloves" },
    { keyword: "FernlineApparel aprons" },
    { keyword: "ownbrand plant stand" },
    { keyword: "terracotta gradient" },
    { keyword: "enamel mugs" },
    { keyword: "linen T-shirts" },
    ranked("Nell Ashdown", "/team/nell-ashdown"),
    ranked("Omar Vance", "/athletes/omar-vance"),
    ranked("Ida Thorne", "/ambassadors/ida-thorne"),
    ranked("meadow edition", "/products/meadow-hoodie"),
    ranked("potting soil", "/products/potting-soil"),
    ranked("team planting day", "/plants?ref=/athletes/nell-ashdown"),
    { keyword: "terracotta plant pot" },
    { keyword: "mulch for roses" },
  ];
  const data: SeoRow = {
    domain: "store.ownbrand.com",
    competitors: [rival],
    shortlist,
  };
  const filtered = keywordGapReport(data, "volume");
  expect(filtered.rows.map(({ keyword }) => keyword)).toEqual([
    "potting soil",
    "team planting day",
    "terracotta plant pot",
    "mulch for roses",
  ]);
  expect(filtered.domains).toEqual([rival]);
  expect(filtered.hiddenCount).toBe(11);
  const expanded = keywordGapReport(data, "volume", true);
  expect(expanded.rows.map(({ keyword }) => keyword)).toEqual(
    shortlist.map(({ keyword }) => keyword),
  );
  expect(expanded.hiddenCount).toBe(11);
});

it("hides people and club searches while keeping product and how-to topics", () => {
  const rival = "fernline.example";
  const ranked = (keyword: string, intent: string, path: string) => ({
    keyword,
    intent,
    competitors: { [rival]: { position: 2, url: `https://${rival}${path}` } },
  });
  const data: SeoRow = {
    competitors: [rival],
    shortlist: [
      ranked("nell ashdown", "informational", "/pages/nell-ashdown-athletes"),
      ranked(
        "omar vance",
        "informational",
        "/blogs/news/meet-omar-vance-prizewinning-grower-and-allotment-host",
      ),
      ranked("willowbank club", "navigational", "/pages/community"),
      ranked("fern fertilizer", "commercial", "/products/fern-fertilizer"),
      ranked(
        "best potting soil",
        "commercial",
        "/blogs/tips/best-potting-soil",
      ),
      ranked("root pruning", "informational", "/blog/root-pruning"),
      ranked("potting soil", "navigational", "/products/potting-soil"),
    ],
  };
  const topics = "Fern fertilizer and potting soil for houseplants.";
  expect(
    keywordGapReport(data, "volume", false, topics).rows.map(
      ({ keyword }) => keyword,
    ),
  ).toEqual([
    "fern fertilizer",
    "best potting soil",
    "root pruning",
    "potting soil",
  ]);
  expect(keywordGapReport(data, "volume", true, topics).hiddenCount).toBe(3);
});

it("hides a club found through an event page while keeping club and gardening topics", () => {
  const rival = "fernline.example";
  // Every field a saved gap row holds.
  const savedRow = {
    kd: 3,
    aio: true,
    cpc: null,
    gap: "missing",
    avgRd: 5,
    score: 110,
    intent: "informational",
    volume: 440,
    barrier: null,
    keyword: "willowbank club",
    yourUrl: null,
    competitors: {
      [rival]: {
        url: "https://fernline.example/blogs/news/planting-for-the-willowbank-open-day",
        position: 12,
      },
    },
    yourPosition: null,
  };
  const ranked = (keyword: string, path: string) => ({
    keyword,
    intent: "informational",
    competitors: { [rival]: { position: 2, url: `https://${rival}${path}` } },
  });
  const data = {
    domain: "2cuploam.example",
    competitors: [rival],
    shortlist: [
      savedRow,
      ranked("harbor team", "/blogs/news/planting-for-the-harbor-show"),
      ranked("club planting", "/blogs/news/club-planting"),
      ranked("garden club plan", "/blogs/news/garden-club-plan"),
      ranked("fern fertilizer", "/products/fern-fertilizer"),
      ranked(
        "garden club",
        "/blogs/news/planting-for-the-willowbank-garden-day",
      ),
      ranked("allotment team", "/blogs/news/allotment-team-rota-ideas"),
      ranked("lantern racing", "/blogs/news/lantern-snail-race-results"),
    ],
  } satisfies SeoRow;
  const topics = "Garden club planting and fern fertilizer for beginners.";
  const report = keywordGapReport(data, "volume", false, topics);
  expect(report.rows.map(({ keyword }) => keyword)).toEqual([
    "club planting",
    "garden club plan",
    "fern fertilizer",
    "garden club",
    "allotment team",
  ]);
  expect(report.hiddenCount).toBe(3);
  expect(
    keywordGapReport(data, "volume", true, topics).rows.map(
      ({ keyword }) => keyword,
    ),
  ).toEqual(data.shortlist.map(({ keyword }) => keyword));
});

it("keeps the products the business sells and hides unrelated merch", () => {
  const report = keywordGapReport(
    {
      shortlist: [
        { keyword: "running shirts", yourUrl: "https://own.test/products/running-shirt" },
        { keyword: "insulated bottles", competitors: {
          "rival.test": { position: 2, url: "https://rival.test/products/insulated-bottle" },
        } },
        { keyword: "running mugs" },
        { keyword: "limited edition", yourUrl: "https://own.test/products/logo-stickers" },
      ],
    },
    "volume",
    false,
    "We sell running shirts and insulated water bottles.",
  );
  expect(report.rows.map(({ keyword }) => keyword)).toEqual([
    "running shirts",
    "insulated bottles",
  ]);
});
