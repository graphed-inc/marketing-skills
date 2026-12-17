import type { WarehouseValue } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it } from "vitest";
import {
  adId,
  library,
  libraryInput,
  saveListing,
  saveTags,
  selectForTag,
} from "../library.js";
import { z } from "zod";
import { tagAds } from "../analysis.js";
import { listAds, normalizeMeta, toolIds } from "../sources.js";

it("binds literal keyword and dashboard filters and reports the next page", async () => {
  const requests: { sql: string; params: string }[] = [];
  const db = drizzle(async (sql, params) => {
    requests.push({ sql, params: JSON.stringify(params) });
    if (sql.includes("count(*)")) return { rows: [[2]] };
    return {
      rows: ["first", "second"].map((id) => [
        id,
        "acme.com",
        "meta",
        id,
        "Acme",
        null,
        "2026-12-10",
        "2026-12-11",
        true,
        "Sale",
        "Buyer headline",
        "Buy",
        "https://acme.com",
        "image",
        [],
        null,
        null,
        null,
        "offer",
        "Discount",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ]),
    };
  });
  const result = await library(
    db,
    libraryInput.parse({
      competitor: "acme.com",
      platform: "meta",
      active: true,
      hookType: "offer",
      angle: "Discount",
      search: "25%_off",
      limit: 1,
    }),
  );
  expect(result).toMatchObject({
    total: 2,
    nextOffset: 1,
    ads: [
      {
        id: "first",
        competitor: "acme.com",
        platform: "meta",
        headline: "Buyer headline",
        active: true,
      },
    ],
  });
  expect(result.ads).toHaveLength(1);
  for (const request of requests) {
    expect(request.sql).toContain('from "ad-spy"."ads"');
    expect(request.sql).not.toContain("25%_off");
    expect(JSON.parse(request.params)).toEqual(
      expect.arrayContaining([
        "acme.com",
        "meta",
        true,
        "offer",
        "Discount",
        "%25\\%\\_off%",
      ]),
    );
  }
});

it.each([
  { complete: false, partial: true, writesActive: false },
  { complete: false, partial: false, writesActive: false },
  { complete: true, partial: false, writesActive: true },
])(
  "updates known Meta ad status only at the end of the listing ($complete, partial $partial)",
  async ({ complete, partial, writesActive }) => {
    const statements: string[] = [];
    const db = drizzle(async (statement) => {
      statements.push(statement);
      return { rows: [] };
    });
    await saveListing(db, { domain: "acme.com", name: "Acme" }, "meta", {
      fresh: [],
      seen: [{ externalId: "known", active: false }],
      inactive: complete ? ["missing"] : [],
      complete,
      partial,
      observed: true,
      budgetStopped: false,
      warnings: [],
    });
    expect(statements[0]).toContain('"last_seen_at"');
    expect(
      statements.some((statement) => statement.includes('"active" =')),
    ).toBe(writesActive);
  },
);

it("persists Google detail fields and dates from the transparency library", async () => {
  const competitor = {
    domain: "acme.com",
    name: "Acme",
    googleAdvertiserId: "AR123",
  };
  const libraryUrl =
    "https://adstransparency.google.com/advertiser/AR123/creative/CR456";
  const listing = await listAds(
    "google",
    competitor,
    new Set(["CR789", "CR999"]),
    { cap: 2, transcripts: false, now: Date.parse("2026-12-12") },
    async (tool, input): Promise<WarehouseValue> => {
      if (tool === toolIds.google)
        return {
          ads: [
            {
              creativeId: "CR456",
              advertiserName: "Acme",
              adUrl: libraryUrl,
              format: "VIDEO",
              lastShown: "2026-12-09",
            },
            { creativeId: "CR789", lastShown: "2026-12-11" },
            { creativeId: "CR999", lastShown: "invalid date" },
          ],
        };
      expect(tool).toBe(toolIds.googleDetail);
      expect(input).toEqual({ url: libraryUrl });
      return {
        advertiserId: "AR123",
        creativeId: "CR456",
        format: "VIDEO",
        firstShown: "2026-11-01T00:00:00Z",
        lastShown: "2026-12-10T00:00:00Z",
        overallImpressions: { min: "1000", max: "2000" },
        variations: [
          { youtubeUrl: "https://www.youtube.com/watch?v=abc123XYZ" },
          { headline: "Try Acme Notebooks", description: "Paper that takes any pen" },
          { callToAction: "Shop now", destinationUrl: "https://acme.com/notebooks" },
        ],
      };
    },
  );
  const writes: { statement: string; params: string[] }[] = [];
  const db = drizzle(async (statement, params) => {
    writes.push({ statement, params: params.map((param) => String(param)) });
    return { rows: [] };
  });
  await saveListing(db, competitor, "google", listing);
  expect(listing.fresh[0]).toMatchObject({
    externalId: "CR456",
    headline: "Try Acme Notebooks",
    copy: "Paper that takes any pen",
    cta: "Shop now",
    landingUrl: "https://acme.com/notebooks",
    impressions: { min: 1000, max: 2000 },
    active: true,
  });
  expect(writes[0]?.params).toEqual(
    expect.arrayContaining([
      "2026-11-01T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
    ]),
  );
  expect(writes[1]?.params).toContain("2026-12-11T00:00:00.000Z");
  expect(writes[2]?.params).toContain("CR999");
  expect(writes[2]?.statement).not.toContain('"last_seen_at" =');
});

it("writes valid tags from all eight paid Meta batches despite individual invalid tuples", async () => {
  const brands = ["Inkwell", "Quire"];
  const items = brands.flatMap((brand) =>
    Array.from({ length: 20 }, (_, index) => {
      const externalId = 800_000_000_000_000 + index;
      const ad = normalizeMeta({
        ad_archive_id: index % 2 ? String(externalId) : externalId,
        page_name: brand,
        is_active: true,
        snapshot: {
          display_format: "image",
          body: { text: `Fill your next notebook with ${brand} pens.` },
          title: `Notebook ${index + 1}`,
          cta_text: "Shop now",
          link_url: `https://${brand.toLowerCase()}.example/products/pens`,
        },
      });
      return {
        id: adId(`${brand.toLowerCase()}.example`, "meta", ad.externalId),
        ad,
      };
    }),
  );
  const writes: { id: string; hook: string }[] = [];
  const db = drizzle(async (statement, params) => {
    if (statement.startsWith('update "ad-spy"."ads"')) {
      const hookColumn = /"hook" = \$(\d+)/.exec(statement);
      writes.push({
        id: String(params.at(-1)),
        hook: String(params[Number(hookColumn?.[1]) - 1]),
      });
    }
    return { rows: [] };
  });
  const requests: string[] = [];
  const tagged = await tagAds(
    items,
    async (key, _instructions, input) => {
      requests.push(key);
      const batch = z.array(z.object({ headline: z.string() })).parse(input);
      const rows = batch.map(({ headline }, index) => ({
        index,
        hook: headline,
        hookType: "bold claim",
        angle: "Better pens",
        offer: null,
        creativeStyle: "static product",
        audience: "Office workers",
        emotions: [],
        painPoints: ["Running out of ink"],
        benefits: ["Easy refills"],
        tags: ["pens"],
      }));
      return rows;
    },
    (batch) => saveTags(db, batch),
  );

  expect(requests).toEqual([
    "tag:0",
    "tag:5",
    "tag:10",
    "tag:15",
    "tag:20",
    "tag:25",
    "tag:30",
    "tag:35",
  ]);
  const expected = items;
  expect(tagged.tagged).toHaveLength(40);
  expect(tagged.untagged).toEqual([]);
  expect(writes).toEqual(
    expected.map(({ id, ad }) => ({ id, hook: ad.headline })),
  );
});

it.each([{ ids: [] }, { ids: ["meta:inkwell.example:123"] }])(
  "skips stored tagged ads when re-tagging with IDs $ids",
  async ({ ids }) => {
    const statements: string[] = [];
    const db = drizzle(async (statement) => {
      statements.push(statement);
      return {
        rows: statement.includes('"tagged_at" is null')
          ? []
          : [
              [
                "meta:inkwell.example:123",
                "Pens",
                "Pens for work",
                null,
                null,
                "image",
                null,
              ],
            ],
      };
    });
    const candidates = await selectForTag(db, ids, 300);
    const calls: string[] = [];
    const result = await tagAds(
      candidates.map(({ id, ...ad }) => ({ id, ad })),
      async (key) => {
        calls.push(key);
        return "[]";
      },
    );
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('"tagged_at" is null');
    expect(calls).toEqual([]);
    expect(result).toEqual({ tagged: [], untagged: [], warnings: [] });
  },
);
