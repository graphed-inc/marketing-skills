import type { WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { settings } from "../inputs.js";
import {
  estimatePull,
  estimateResearch,
  conceptsEstimate,
  brandDraftEstimate,
  retagEstimate,
  fitsDailyBudget,
} from "../budget.js";
import {
  normalizeMeta,
  normalizeGoogle,
  normalizeLinkedIn,
  listAds,
  resolveCompetitors,
} from "../sources.js";
import {
  tagAds,
  parseMatrix,
  parseCellTags,
  parseConcepts,
  scoreCells,
} from "../analysis.js";
import { initialSetup, setupTransition } from "../setup.js";
import { homepageText } from "../homepage.js";
import { spendMicros } from "../usage-storage.js";
import { estimateText } from "../app/utils/as-display.js";

const competitor = { name: "Acme", domain: "acme.com", metaPageId: "7" };
const config = settings.parse({
  brand: { domain: "brand.com", name: "Brand" },
  competitors: [
    competitor,
    { name: "Beta", domain: "beta.com", metaPageId: "8" },
    { name: "Gamma", domain: "gamma.com", metaPageId: "9" },
  ],
});
const meta = (id: string) => ({
  ad_archive_id: id,
  is_active: true,
  snapshot: {
    display_format: "DCO",
    body: { text: "{{ product }}" },
    cards: [
      {
        body: "Real copy",
        title: "Real title",
        video_sd_url: "https://cdn.example.com/v.mp4",
        video_preview_image_url: "https://cdn.example.com/p.jpg",
      },
    ],
  },
});
const google = (id: string) => ({
  creativeId: id,
  adUrl: `https://adstransparency.google.com/advertiser/AR1/creative/${id}`,
  lastShown: "2026-12-11",
});
const linkedIn = (id: string) => ({
  id,
  advertiser: "Acme",
  adType: "Video Ad",
  description: "Message",
  videoSources: [
    { src: "https://cdn.example.com/low.mp4", bitrate: 100 },
    { src: "https://cdn.example.com/high.mp4", bitrate: 900 },
  ],
});

it("normalizes source ad formats, creative text and returned media", () => {
  expect(normalizeMeta(meta("M"))).toMatchObject({
    externalId: "M",
    copy: "Real copy",
    headline: "Real title",
    mediaType: "video",
    active: true,
    media: [{ thumbnail: "https://cdn.example.com/p.jpg" }],
  });
  expect(
    normalizeGoogle(
      google("G"),
      {
        variations: [
          {},
          {
            headline: "G headline",
            description: "G desc",
            youtubeUrl: "https://www.youtube.com/watch?v=abc123XYZ",
            destinationUrl: "https://acme.com",
          },
        ],
        overallImpressions: { min: "1000", max: "2000" },
      },
      Date.parse("2026-12-12"),
    ),
  ).toMatchObject({
    externalId: "G",
    headline: "G headline",
    copy: "G desc",
    landingUrl: "https://acme.com",
    impressions: { min: 1000, max: 2000 },
    active: true,
  });
  expect(normalizeLinkedIn(linkedIn("L"))).toMatchObject({
    externalId: "L",
    advertiser: "Acme",
    copy: "Message",
    media: [{ url: "https://cdn.example.com/high.mp4" }],
  });
});

it("walks Meta's entire active listing after reaching the insertion cap, and determines missing ids only on a complete scan", async () => {
  const calls: string[] = [];
  const result = await listAds(
    "meta",
    competitor,
    new Set(["known", "missing"]),
    { cap: 1, transcripts: false },
    async (_id, input): Promise<WarehouseValue> => {
      calls.push(String(input.cursor ?? ""));
      return input.cursor
        ? { results: [meta("known")] }
        : { results: [meta("new"), meta("overflow")], cursor: "next" };
    },
  );
  expect(calls).toEqual(["", "next"]);
  expect(result.fresh.map((ad) => ad.externalId)).toEqual(["new"]);
  expect(result.inactive).toEqual(["missing"]);
  const broken = await listAds(
    "meta",
    competitor,
    new Set(["known"]),
    { cap: 1, transcripts: false },
    async () => ({ results: [meta("new")], cursor: "same" }),
  );
  expect(broken).toMatchObject({ inactive: [], complete: false });
});

it("stops Google and LinkedIn at the first page without net-new ids, and only enriches fresh Google ads", async () => {
  for (const platform of ["google", "linkedin"] as const) {
    const calls: string[] = [];
    const ad = platform === "google" ? google : linkedIn;
    const result = await listAds(
      platform,
      competitor,
      new Set(["known"]),
      { cap: 3, transcripts: false },
      async (id, input): Promise<WarehouseValue> => {
        calls.push(id);
        if (id.endsWith("/google/ad")) return { variations: [] };
        return input.cursor || input.paginationToken
          ? {
              ads: [ad("known"), ad("new")],
              cursor: "unused",
              paginationToken: "unused",
            }
          : { ads: [ad("new")], cursor: "next", paginationToken: "next" };
      },
    );
    expect(result.fresh.map((item) => item.externalId)).toEqual(["new"]);
    expect(calls).toHaveLength(platform === "google" ? 3 : 2);
  }
});

it("enforces per-platform caps and limits optional paid enrichment to accepted fresh ads", async () => {
  for (const platform of ["meta", "google", "linkedin"] as const) {
    const calls: string[] = [];
    const result = await listAds(
      platform,
      competitor,
      new Set(["a"]),
      { cap: 2, transcripts: true },
      async (id): Promise<WarehouseValue> => {
        calls.push(id);
        if (id.endsWith("transcript"))
          return { transcript: [{ text: "Buyer words" }] };
        if (id.endsWith("/google/ad")) return { variations: [] };
        return {
          results: ["a", "b", "c", "d"].map(meta),
          ads: ["a", "b", "c", "d"].map((id) =>
            platform === "google" ? google(id) : linkedIn(id),
          ),
        };
      },
    );
    expect(result.fresh.map((ad) => ad.externalId)).toEqual(["b", "c"]);
    expect(calls).toHaveLength(platform === "linkedin" ? 1 : 3);
    if (platform === "meta")
      expect(result.fresh[0]?.transcript).toBe("Buyer words");
  }
});

it("tags in bounded text batches", async () => {
  const ads = Array.from({ length: 11 }, (_, i) => ({
    id: String(i),
    ad: normalizeMeta(meta(String(i))),
  }));
  const sizes: number[] = [];
  const tags = await tagAds(ads, async (_key, _instructions, input) => {
    const rows = Array.isArray(input) ? input : [];
    sizes.push(rows.length);
    return rows.map((_, index) => ({
      index,
      hook: "Real title",
      hookType: "question",
      angle: "Save time",
      offer: null,
      creativeStyle: "other",
      audience: "Buyers",
      emotions: [],
      painPoints: [],
      benefits: ["Speed"],
      tags: [],
    }));
  });
  expect(sizes).toEqual([5, 5, 1]);
  expect(tags.tagged.map(({ id }) => id)).toEqual(ads.map(({ id }) => id));
  expect(tags.tagged[0]?.tags).toMatchObject({
    hookType: "question",
    benefits: ["Speed"],
  });
});

it("scores demand and coverage independently and marks crowded cells", () => {
  expect(
    scoreCells([
      { weight: 10, strength: 0 },
      { weight: 5, strength: 2 },
      { weight: 1, strength: 4 },
    ]),
  ).toEqual([
    {
      weight: 10,
      strength: 0,
      demand: 1,
      coverage: 0,
      score: 1,
      crowded: false,
    },
    {
      weight: 5,
      strength: 2,
      demand: 0.5,
      coverage: 0.5,
      score: 0.25,
      crowded: false,
    },
    {
      weight: 1,
      strength: 4,
      demand: 0.1,
      coverage: 1,
      score: 0,
      crowded: true,
    },
  ]);
  expect(scoreCells([{ weight: 0, strength: 0 }])[0]?.score).toBe(0);
});

it("parses a bounded matrix and validates cell coordinates and weights", () => {
  const matrix = parseMatrix({
    personas: ["Buyers"],
    needs: [
      { kind: "pain", label: "Too slow" },
      { kind: "outcome", label: "More time" },
    ],
  });
  expect(matrix).toEqual({
    personas: ["Buyers"],
    needs: [
      ["pain", "Too slow"],
      ["outcome", "More time"],
    ],
  });
  expect(parseCellTags([{ item: 0, persona: 0, need: 1, weight: 3 }], matrix, 1)).toEqual([{ item: 0, persona: 0, need: 1, weight: 3 }]);
  expect(() => parseCellTags([{ item: 0, persona: 2, need: 1, weight: 3 }], matrix, 1)).toThrow();
  expect(() => parseCellTags([{ item: 0, persona: 0, need: 1, weight: 4 }], matrix, 1)).toThrow();
  expect(
    parseCellTags(
      [
        { item: 0, persona: 0, need: 1, weight: 3 },
        { item: 0, persona: 0, need: 1, weight: 2 },
      ],
      matrix,
      1,
    ),
  ).toEqual([{ item: 0, persona: 0, need: 1, weight: 3 }]);
  expect(
    parseMatrix({
      personas: Array.from({ length: 7 }, (_, i) => String(i)),
      needs: [{ kind: "pain", label: "Time" }],
    }).personas,
  ).toEqual(["0", "1", "2", "3", "4", "5"]);
});

it("parses up to three distinct, typed concepts", () => {
  const concepts = ["Fast", "Easy", "Predictable"].map((title) => ({
    title,
    format: "static",
    hook: "I ran out of time",
    angle: title,
    script: ["Show a typical day"],
    cta: "Try it",
    customerWords: ["ran out of time"],
  }));
  expect(
    parseConcepts({ positioning: "Get time back", concepts }).concepts,
  ).toEqual(concepts);
  expect(
    parseConcepts({
      positioning: "Get time back",
      concepts: concepts.slice(1),
    }).concepts,
  ).toEqual(concepts.slice(1));
});

it("reports pull estimates, bounded research, and LLM calls separately", () => {
  expect(estimatePull(config, "first")).toMatchObject({
    toolCredits: 15.5664,
    aiCredits: 2.5236,
    credits: 18.09,
    aiEstimated: true,
    llmCalls: 36,
    maxCredits: 58.779,
    maxListingCalls: 165,
    maxEnrichmentCalls: 60,
  });
  expect(estimatePull(config, "quiet")).toMatchObject({
    credits: 2.5944,
    maxCredits: 58.779,
    llmCalls: 0,
  });
  expect(estimateResearch(false)).toMatchObject({
    toolCredits: 2.162,
    aiCredits: 0.864,
    credits: 3.026,
    maxCredits: 7.6648,
    aiEstimated: true,
    llmCalls: 20,
    redditQueries: 3,
    youtubeQueries: 2,
  });
  expect(estimateResearch(true)).toMatchObject({
    credits: 3.831,
    maxCredits: 8.4698,
  });
  expect(brandDraftEstimate).toMatchObject({
    credits: 0.0383,
    maxCredits: 0.2447,
  });
  expect(retagEstimate).toMatchObject({ credits: 4.206, maxCredits: 16.89 });
  expect(conceptsEstimate).toMatchObject({
    credits: 0.0666,
    maxCredits: 0.274,
    toolCredits: 0,
    llmCalls: 1,
  });
});

it("prices a concepts draft and an LLM-only research retry in their billed bands", () => {
  const withinBilledBand = (quoted: number, billed: number) => {
    expect(quoted).toBeGreaterThanOrEqual(billed * 0.75);
    expect(quoted).toBeLessThanOrEqual(billed * 1.25);
  };
  withinBilledBand(conceptsEstimate.credits, 0.0835);
  const retry = estimateResearch(false, 100, 70);
  withinBilledBand(retry.credits, 0.638);
  expect(retry).toMatchObject({
    credits: 0.7917,
    toolCredits: 0,
    maxCredits: 4.9115,
  });
});

it("includes up to one repair per call when pricing a cached sample", () => {
  expect(estimateResearch(false, 55, 65)).toMatchObject({
    credits: 0.6225,
    toolCredits: 0,
    maxCredits: 4.0431,
    llmCalls: 14,
    maxLlmCalls: 28,
  });
});

it("counts billed LLM records and outstanding reservations in spend", () => {
  const rows = [
    {
      tool: "llm:tag",
      status: "completed",
      billedMicros: 900_000,
      estimatedMicros: 900_000,
    },
    {
      tool: "llm:matrix",
      status: "reserved",
      billedMicros: null,
      estimatedMicros: 900_000,
    },
    {
      tool: "serper:scrape",
      status: "completed",
      billedMicros: 1150,
      estimatedMicros: 1150,
    },
    {
      tool: "exa:search",
      status: "reserved",
      billedMicros: null,
      estimatedMicros: 8050,
    },
  ];
  expect(spendMicros(rows, false)).toBe(901150);
  expect(spendMicros(rows, true)).toBe(1809200);
  expect(fitsDailyBudget(1, spendMicros(rows, true), 2162)).toBe(false);
});

it("validates setup progression and replaces attempts only after releasing the previous one", () => {
  const start = initialSetup(settings.parse({}));
  expect(start.step).toBe("brand");
  expect(() => setupTransition(start, { ...start, step: "pull" })).toThrow();
  const draft = setupTransition(start, {
    ...start,
    values: {
      ...start.values,
      brand: { domain: "https://www.brand.com", name: "" },
    },
    pending: "draft-1",
  });
  expect(draft.values.brand.domain).toBe("brand.com");
  expect(() =>
    setupTransition(draft, { ...draft, pending: "draft-2" }),
  ).toThrow();
  const reviewed = setupTransition(draft, {
    ...draft,
    pending: undefined,
    step: "competitors",
    values: { ...draft.values, brand: config.brand },
  });
  expect(() =>
    setupTransition(reviewed, { ...reviewed, step: "platforms" }),
  ).toThrow();
  const resolved = setupTransition(reviewed, {
    ...reviewed,
    step: "platforms",
    values: { ...reviewed.values, competitors: config.competitors },
  });
  expect(setupTransition(resolved, { ...resolved, step: "pull" }).step).toBe(
    "pull",
  );
});

it("reuses same-site homepage redirects and extracts text without scripts", async () => {
  const visited: string[] = [];
  const page = await homepageText("example.com", async (url) => {
    visited.push(url);
    return visited.length === 1
      ? {
          status: 302,
          body: "",
          headers: { location: "https://www.example.com/home" },
        }
      : {
          status: 200,
          body: "<h1>Hello</h1><script>ignore</script><p>Buyer language</p>",
          headers: { "content-type": "text/html" },
        };
  });
  expect(visited).toEqual([
    "https://example.com/",
    "https://www.example.com/home",
  ]);
  expect(page).toBe("Hello Buyer language");
  expect(
    await homepageText("example.com", async () => ({
      status: 302,
      body: "",
      headers: { location: "https://elsewhere.com/" },
    })),
  ).toBe("");
});

it.each([
  { pages: 20, requested: 15, partial: true, inactive: [] },
  { pages: 3, requested: 3, partial: false, inactive: ["missing"] },
  { pages: 15, requested: 15, partial: false, inactive: ["missing"] },
])(
  "scans $requested of $pages Meta pages and only deactivates after the end",
  async ({ pages, requested, partial, inactive }) => {
    const calls: number[] = [];
    const listing = await listAds(
      "meta",
      competitor,
      new Set(["still-active", "missing"]),
      { cap: 1, transcripts: false },
      async (_tool, input): Promise<WarehouseValue> => {
        const page = Number(input.cursor ?? 1);
        calls.push(page);
        return page === pages
          ? { results: [meta("still-active")] }
          : { results: [meta(`new-${page}`)], cursor: String(page + 1) };
      },
    );
    expect(calls).toHaveLength(requested);
    expect(listing).toMatchObject({ complete: !partial, partial, inactive });
  },
);

it("estimates a multi-page Meta pull and keeps the estimate within the page limit", async () => {
  const metaOnly = settings.parse({
    competitors: config.competitors.slice(0, 2),
    platforms: ["meta"],
    adsPerPull: 20,
    transcripts: false,
  });
  const calls: string[] = [];
  for (const [index, brand] of metaOnly.competitors.entries()) {
    const pages = index === 0 ? 3 : 2;
    await listAds(
      "meta",
      brand,
      new Set(),
      { cap: 20, transcripts: false },
      async (_tool, input) => {
        const page = Number(input.cursor ?? 1);
        calls.push(brand.domain);
        return {
          results: Array.from({ length: 30 }, (_, row) =>
            meta(`${page}-${row}`),
          ),
          cursor: page < pages ? String(page + 1) : null,
        };
      },
    );
  }
  expect(calls).toHaveLength(5);
  const estimated = estimatePull(metaOnly, "first");
  expect(estimated.listingCalls).toBe(4);
  expect(estimated.credits).toBe(1.4256);
  expect(
    estimatePull({ ...metaOnly, adsPerPull: 50 }, "first").listingCalls,
  ).toBe(6);
  const capped = estimatePull({ ...metaOnly, maxMetaPages: 1 }, "first");
  expect(capped).toMatchObject({ listingCalls: 2, maxListingCalls: 2 });
});

it("allows for stored Meta ads in the listing estimate", () => {
  const competitors = [...config.competitors, {
    name: "Delta", domain: "delta.com", metaPageId: "10",
  }];
  const metaOnly = settings.parse({
    ...config, competitors, platforms: ["meta"], adsPerPull: 20, transcripts: false,
  });
  const known = competitors.map(({ domain }) => ({
    competitor: domain, platform: "meta" as const, count: 20,
  }));
  expect(estimatePull(metaOnly, "first", known)).toMatchObject({
    listingCalls: 24,
    toolCredits: 5.1888,
    maxListingCalls: 60,
  });
  expect(estimatePull({ ...metaOnly, maxMetaPages: 3 }, "quiet", known))
    .toMatchObject({ listingCalls: 12, maxListingCalls: 12 });
});

it("lists Google by domain without a separate advertiser lookup and explains its cost", async () => {
  const calls: string[] = [];
  const quire = {
    name: "Quire Pens & Paper",
    domain: "quire.example",
    metaPageId: "77",
  };
  await listAds(
    "google",
    quire,
    new Set(),
    { cap: 20, transcripts: false },
    async (id, input): Promise<WarehouseValue> => {
      calls.push(id);
      if (id.endsWith("/google/ad")) return {};
      expect(input).toEqual({ domain: quire.domain });
      return { ads: Array.from({ length: 20 }, (_, index) => google(String(index))) };
    },
  );
  expect(calls).toMatchObject([
    "scrapecreators:v1/google/company/ads",
    ...Array<string>(20).fill("scrapecreators:v1/google/ad"),
  ]);
  const pullConfig: typeof config = {
    ...config,
    competitors: [quire],
    platforms: ["meta", "google"],
  };
  const pull = estimatePull(pullConfig, "first");
  const meta = estimatePull({ ...pullConfig, platforms: ["meta"] }, "first");
  expect(pull.listingCalls - meta.listingCalls).toBe(1);
  expect(pull.maxEnrichmentCalls - meta.maxEnrichmentCalls).toBe(20);
  expect(pull.toolCredits - meta.toolCredits).toBeCloseTo(4.5402);
  expect(estimateText(pull)).toContain("Google lists by domain for Quire Pens & Paper");
});

it("resolves Meta defaults ahead of lookalikes and drops names without whole token overlap", async () => {
  const rows = [
    { name: "FernHouse", domain: "fernhouse.example" },
    { name: "Moss Den", domain: "mossden.example" },
    { name: "inK Stationers", domain: "inkpads.example" },
  ];
  const matches = await resolveCompetitors(rows, async (_, { query }): Promise<WarehouseValue> => ({
    searchResults: query === "FernHouse"
      ? [
          { name: "Housely", page_id: "1" },
          { name: "Fernanda Housel", page_id: "2" },
          { name: "Fernández Houses", page_id: "3" },
          { name: "Fern House", page_id: "201" },
        ]
      : query === "Moss Den"
        ? [{ name: "MOSS-DEN", page_id: "202" }]
        : [
            { name: "inK Stationers", page_id: "4" },
            { name: "inK Stationers", page_id: "203", verification: "BLUE_VERIFIED" },
          ],
  }));
  expect(matches.candidates.map(({ competitor }) => competitor.metaPageId)).toEqual([
    "201", "202", "203",
  ]);
  expect(matches.candidates[0]?.meta.map(({ id }) => id)).toEqual(["201"]);
});

it.each([false, true])("pulls all selected Meta accounts with independent cursors (partial: %s)", async (partial) => {
  const calls: WarehouseValue[] = [];
  const listing = await listAds(
    "meta",
    { ...competitor, metaPageIds: ["7", "17", "17"] },
    new Set(["old", "known-parent"]),
    { cap: 1, maxMetaPages: 2, transcripts: false },
    async (_, { pageId, cursor }) => {
      calls.push([pageId ?? null, cursor ?? null]);
      if (!cursor) return { results: [meta(`new-${pageId}`)], cursor: "next" };
      if (pageId === "17") {
        return {
          results: [meta("known-parent"), meta("new-7")],
          ...(partial ? { cursor: "next-page" } : {}),
        };
      }
      return { results: [] };
    },
  );
  expect(calls).toEqual([["7", null], ["7", "next"], ["17", null], ["17", "next"]]);
  expect(listing).toMatchObject({
    fresh: [{ externalId: "new-7" }, { externalId: "new-17" }],
    seen: [{ externalId: "known-parent" }],
    inactive: partial ? [] : ["old"],
    complete: !partial,
    partial,
  });
});

it("scales Meta pull estimates with distinct selected accounts", () => {
  const twoAccounts = settings.parse({
    ...config,
    competitors: [
      { ...competitor, metaPageIds: ["7", "17"] },
      { name: "Beta", domain: "beta.com" },
    ],
    platforms: ["meta"],
    transcripts: true,
  });
  expect(estimatePull(twoAccounts, "first")).toMatchObject({
    listingCalls: 4,
    maxListingCalls: 30,
    maxEnrichmentCalls: 40,
    maxLlmCalls: 16,
  });
  const known = [{ competitor: "acme.com", platform: "meta" as const, count: 20 }];
  expect(estimatePull(twoAccounts, "quiet", known)).toMatchObject({
    listingCalls: 8,
    toolCredits: 1.7296,
  });
});

it("uses keyword ad results to suggest parent pages and keeps existing selections", async () => {
  const rival = { name: "Acme", domain: "acme.com" };
  const calls: string[] = [];
  const read = async (tool: string): Promise<WarehouseValue> => {
    calls.push(tool);
    if (tool.endsWith("/search/companies")) {
      return { searchResults: [{ page_id: "7", name: "Acme" }] };
    }
    if (tool.endsWith("/search/ads")) {
      return { results: [
        {
          page_id: 17,
          page_name: "Parent Company",
          snapshot: { cards: [{ link_url: "https://other.com" }, { link_url: "https://acme.com/new" }] },
        },
        {
          snapshot: { page_id: "27", page_name: "Retail Holdings", body: { text: "Visit acme.com." } },
        },
      ] };
    }
    return {};
  };
  const { candidates } = await resolveCompetitors([rival], read);
  expect(calls).toHaveLength(3);
  expect(candidates[0]).toMatchObject({
    competitor: { metaPageId: "7", metaPageIds: ["17"] },
    metaAdvertisers: [
      { id: "17", name: "Parent Company", exactDomain: true },
      { id: "27", name: "Retail Holdings", exactDomain: false },
    ],
  });
  const existing = { ...rival, metaPageIds: ["42"] };
  expect((await resolveCompetitors([existing], read)).candidates[0]?.competitor).toEqual(existing);
});
