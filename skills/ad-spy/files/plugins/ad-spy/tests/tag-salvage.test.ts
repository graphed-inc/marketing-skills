import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AppSql,
  AppTools,
  StepContext,
  WarehouseValue,
} from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
  readTagRows,
  tagAds,
  type TaggedAd,
} from "../analysis.js";
import { adId, saveTags } from "../library.js";
import { listAds, toolIds } from "../sources.js";
import { askModel } from "../workflows/paid-tools.js";

const row = (
  index: number,
  overrides: Record<string, WarehouseValue> = {},
) => ({
  index,
  hook: "A desk that stays tidy",
  hookType: "bold claim",
  angle: "Less clutter",
  offer: null,
  creativeStyle: "lifestyle photo",
  audience: "Office workers",
  emotions: ["confidence"],
  painPoints: ["lost pens"],
  benefits: ["more space"],
  tags: ["stationery"],
  ...overrides,
});

it("keeps each Google creative's text and offer attached to its ID after row repair", async () => {
  const competitor = {
    name: "Acme",
    domain: "acme.com",
    googleAdvertiserId: "AR123",
  };
  const creatives = [
    { creativeId: "CR101", headline: "Notebooks for long meetings", offer: "Free Sample Pack" },
    { creativeId: "CR102", headline: "Pens for exam day", offer: "20% Off" },
    { creativeId: "CR103", headline: "No Lines, No Margins", offer: null },
    { creativeId: "CR104", headline: "Refills for your next notebook", offer: "Free Shipping" },
  ].map((creative) => ({
    ...creative,
    adUrl: `https://adstransparency.google.com/advertiser/AR123/creative/${creative.creativeId}`,
  }));
  const { fresh } = await listAds(
    "google",
    competitor,
    new Set(),
    { cap: 4, transcripts: false },
    async (tool, input): Promise<WarehouseValue> => {
      if (tool === toolIds.google)
        return {
          ads: creatives.map(({ creativeId, adUrl }) => ({
            creativeId,
            adUrl,
            advertiserName: competitor.name,
          })),
        };
      expect(tool).toBe(toolIds.googleDetail);
      const creative = creatives.find(({ adUrl }) => adUrl === input.url);
      if (!creative) throw new Error("Unexpected creative URL");
      return {
        variations: [{ headline: creative.headline, description: creative.offer }],
      };
    },
  );
  const inputs: WarehouseValue[] = [];
  const writes: { id: string; offer: string | null }[] = [];
  const db = drizzle(async (sql, params) => {
    const offerParam = /"offer" = \$(\d+)/.exec(sql);
    writes.push({
      id: z.string().parse(params.at(-1)),
      offer: z.string().nullable().parse(params[Number(offerParam?.[1]) - 1]),
    });
    return { rows: [] };
  });
  const result = await tagAds(
    fresh.map((ad) => ({
      id: adId(competitor.domain, "google", ad.externalId),
      ad,
    })),
    async (key, _instructions, data) => {
      inputs.push(data);
      if (key === "tag:0")
        return [
          row(3, { offer: "Free Shipping", tags: null }),
          row(0, { offer: "Free Sample Pack" }),
          row(1, { offer: "20% Off", tags: null }),
          row(2),
        ];
      expect(key).toBe("tag:0:rows");
      return [row(1, { offer: "20% Off" }), row(0, { offer: "Free Shipping" })];
    },
    (batch) => saveTags(db, batch),
  );
  expect(inputs[0]).toMatchObject(
    creatives.map(({ headline, offer }) => ({ headline, copy: offer })),
  );
  expect(inputs[1]).toMatchObject([
    { headline: "Refills for your next notebook", copy: "Free Shipping" },
    { headline: "Pens for exam day", copy: "20% Off" },
  ]);
  expect(result.untagged).toEqual([]);
  expect(writes).toEqual([
    { id: "google:acme.com:CR101", offer: "Free Sample Pack" },
    { id: "google:acme.com:CR102", offer: "20% Off" },
    { id: "google:acme.com:CR103", offer: null },
    { id: "google:acme.com:CR104", offer: "Free Shipping" },
  ]);
});

it("stores every valid tag row, repairs only failed rows and keeps tagging later batches", async () => {
  const outputs = [
    // Batch 1: a "null" string and a media type given as a style.
    [
      row(0),
      row(1, { audience: "null" }),
      row(2),
      row(3, { creativeStyle: "image" }),
      row(4),
    ],
    // Batch 2: a media type given as both the style and the hook type.
    [
      row(0),
      row(1),
      row(2),
      row(3),
      row(4, { creativeStyle: "video", hookType: "video" }),
    ],
    // Batch 3: row 2 is missing, so only that row is repaired.
    [row(0), row(1), row(3), row(4)],
    // Repair of batch 3 row 2 still fails.
    [row(0, { hook: 42 })],
    // Batch 4 runs after the failed row.
    [row(0), row(1)],
  ];
  const reservations = new Set<string>();
  const settlements: WarehouseValue[][] = [];
  const cached: string[] = [];
  const db = drizzle(async (query, params) => {
    if (
      query.startsWith('select "id"') &&
      reservations.has(z.string().parse(params[0]))
    )
      return { rows: [[params[0]]] };
    if (query.startsWith('insert into "ad-spy"."tool_calls"'))
      reservations.add(z.string().parse(params[0]));
    if (query.startsWith('update "ad-spy"."tool_calls"')) {
      settlements.push(z.array(z.json()).parse(params).slice(0, 4));
      return { rows: [[params[4]]] };
    }
    if (query.startsWith('insert into "ad-spy"."tool_cache"'))
      cached.push(z.string().parse(params[3]));
    return { rows: [] };
  });
  const sql: AppSql = async () => [];
  const llm = vi.fn<AppTools["llm"]>();
  outputs.forEach((json, index) =>
    llm.mockResolvedValueOnce({
      text: "raw output",
      json,
      model: "fixture",
      run: `trn_${index}`,
      billedMicros: 100,
    }),
  );
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing workflow step storage");
  const contextKey = Symbol.for("graphed.workflow.context");
  const previousContext = Reflect.get(globalThis, contextKey);
  const ads = Array.from({ length: 17 }, (_, index) => ({
    id: `ad-${index}`,
    ad: {
      headline: "Inkwell notebooks",
      copy: "Paper that takes any pen",
      cta: "Shop now",
      landingUrl: null,
      mediaType: index % 2 ? "video" : "image",
      transcript: null,
    },
  }));
  const stored: TaggedAd[][] = [];
  try {
    Reflect.set(
      globalThis,
      contextKey,
      (
        callback: (
          ctx: Pick<StepContext, "db" | "sql"> & { tools: { llm: typeof llm } },
        ) => Promise<object>,
      ) => callback({ db, sql, tools: { llm } }),
    );
    const result = await storage.run(
      { workflowMetadata: { workflowRunId: "run-1" } },
      () =>
        tagAds(ads, askModel("ad-tags", 100), async (batch) => {
          stored.push(batch);
        }),
    );
    expect(stored.map((batch) => batch.length)).toEqual([5, 5, 4, 2]);
    expect(result.tagged).toHaveLength(16);
    expect(result.untagged).toEqual([
      { id: "ad-12", reason: expect.stringContaining("hook") },
    ]);
    const byId = new Map(result.tagged.map(({ id, tags }) => [id, tags]));
    expect(byId.get("ad-1")?.audience).toBeNull();
    expect(byId.get("ad-3")?.creativeStyle).toBe("other");
    expect(byId.get("ad-9")).toMatchObject({
      creativeStyle: "other",
      hookType: "other",
      hook: "A desk that stays tidy",
    });
    expect(llm).toHaveBeenCalledTimes(5);
    const repair = llm.mock.calls[3]?.[0];
    expect(repair?.idempotencyKey).toBe("ad-spy:tag:10:rows");
    const repairData = JSON.stringify(repair?.messages);
    expect(repairData).toContain("missing");
    expect(
      z
        .array(z.json())
        .parse(JSON.parse(z.string().parse(repair?.messages[1]?.content))),
    ).toHaveLength(1);
    expect(cached).toHaveLength(3);
    expect(settlements.map((settlement) => settlement[3])).toEqual([
      "completed",
      "completed",
      "failed",
      "failed",
      "completed",
    ]);
  } finally {
    Reflect.set(globalThis, contextKey, previousContext);
  }
});

it("keeps a whole reply whose rows say \"null\" or name an unknown style", () => {
  const { valid, problems } = readTagRows([
    row(0, { audience: "null" }),
    row(1, { audience: "null", creativeStyle: "video" }),
    row(2, { creativeStyle: "slideshow" }),
    row(3, { creativeStyle: "static product" }),
    row(4, { audience: "N/A" }),
    row(5, { audience: "none" }),
    row(6, { audience: " " }),
  ], 7);
  expect([...problems]).toEqual([]);
  expect([...valid.values()].map(({ audience, creativeStyle }) => [audience, creativeStyle])).toEqual([
    [null, "lifestyle photo"],
    [null, "other"],
    ["Office workers", "other"],
    ["Office workers", "static product"],
    [null, "lifestyle photo"],
    [null, "lifestyle photo"],
    [null, "lifestyle photo"],
  ]);
});

it("offers video creative styles so video ads are not filed as other", () => {
  const rows = ["product video", "lifestyle video", "creator video"].map(
    (creativeStyle, index) => row(index, { creativeStyle }),
  );
  const { valid } = readTagRows(rows, 3);
  expect([...valid.values()].map(({ creativeStyle }) => creativeStyle)).toEqual(
    ["product video", "lifestyle video", "creator video"],
  );
});

const twoAds = ["a", "b"].map((id) => ({
  id,
  ad: {
    headline: id,
    copy: null,
    cta: null,
    landingUrl: null,
    mediaType: "image",
    transcript: null,
  },
}));

it("filters mixed ad-tag row repairs, including lists inside a valid row, and warns", async () => {
  const ask = vi
    .fn<Parameters<typeof tagAds>[1]>()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      row(0, { tags: ["pens", "Pens", 9], emotions: null, extra: "ignored" }),
      row(0, { tags: ["duplicate row"] }),
      row(5),
      row(1, { headline: "invalid scalar", hook: 5 }),
    ]);
  const result = await tagAds(twoAds, ask);
  expect(result.tagged).toMatchObject([
    { id: "a", tags: { tags: ["pens"], emotions: [] } },
  ]);
  expect(result.untagged.map(({ id }) => id)).toEqual(["b"]);
  expect(result.warnings.join(" ")).toMatch(/invalid.*out of range.*duplicate/);
  expect(ask).toHaveBeenCalledTimes(2);
});

it("returns untagged reasons when an ad-tag repair has no usable rows", async () => {
  const ask = vi
    .fn<Parameters<typeof tagAds>[1]>()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([row(9), row(0, { hook: 9 })]);
  const result = await tagAds(twoAds, ask);
  expect(result.tagged).toEqual([]);
  expect(result.untagged).toEqual([
    { id: "a", reason: expect.stringContaining("hook") },
    { id: "b", reason: "row missing from the response" },
  ]);
  expect(ask).toHaveBeenCalledTimes(2);
});

it("falls back to usable tag fields when an ad's repair has no valid row", async () => {
  const ask = vi
    .fn<Parameters<typeof tagAds>[1]>()
    .mockResolvedValueOnce([
      row(0, { tags: ["Pens", 9] }),
      row(0, { hook: 5 }),
      row(1),
    ])
    .mockResolvedValueOnce([]);
  const result = await tagAds(twoAds, ask);
  expect(result.tagged).toMatchObject([
    { id: "a", tags: { tags: ["Pens"] } },
    { id: "b" },
  ]);
  expect(result.warnings.join(" ")).toContain("Kept valid fields from the first reply");
  expect(ask).toHaveBeenCalledTimes(2);
});
