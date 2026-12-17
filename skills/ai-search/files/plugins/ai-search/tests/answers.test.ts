import type { TextLlm } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import {
  cloroInput,
  engineConfigs,
  normalize,
  normalizeLlm,
  sourcesOf,
} from "../engines.js";
import { defaultEngines, engine } from "../inputs.js";
import { analyze, isBranded, match } from "../analyze.js";
import { cloroAnswers } from "./cloro-answers.js";

const brand = {
  brand: "North Star",
  domain: "north.example",
  aliases: ["North Analytics"],
  competitors: [
    { name: "Different", domain: "different.ai" },
    { name: "Copper Kettle", domain: "copperkettle.example" },
  ],
  facts: ["Plans start at $20."],
};

it.each(["chatgpt", "aio", "aimode", "gemini"] as const)(
  "normalizes a %s answer and its cited pages",
  (engine) => {
    const { text, sources } = normalize(engine, cloroAnswers[engine]);
    expect(text).toMatch(/choose a pot with drainage and a gritty soil mix\.$/);
    expect(sources.map(({ url }) => url)).toEqual([
      "https://mossden.example/soil",
      "https://fernhouse.example/potting",
    ]);
  },
);

it("handles Copilot's sync envelope and empty AI Overviews", () => {
  expect(
    normalize("copilot", {
      response: {
        markdown: "Here is the answer.",
        citations: ["https://other.example"],
      },
    }),
  ).toMatchObject({ ok: true, sources: [{ url: "https://other.example/" }] });
  expect(normalize("aio", { response: { organicResults: [] } })).toMatchObject({
    ok: false,
    sources: [],
  });
});
it.each(["perplexity/sonar", "anthropic/claude-haiku-4.5:online"])(
  "normalizes %s with inline sources",
  (model) => {
    expect(
      normalizeLlm({
        model,
        text: "See [review](https://reviews.example/test?utm_source=ai).",
      }),
    ).toMatchObject({
      model,
      ok: true,
      sources: [{ url: "https://reviews.example/test" }],
    });
  },
);
it("cleans citation URLs, deduplicates, and derives the domain from the link", () => {
  expect(
    sourcesOf([
      {
        url: "https://www.example.com/p?utm_source=ai&keep=yes#:~:text=hi",
        domain: "wrong.example",
      },
      { link: "https://example.com/p?keep=yes" },
      { url: "https://www.google.com/search?q=example" },
      { url: "javascript:alert(1)" },
    ]),
  ).toEqual([
    {
      url: "https://example.com/p?keep=yes",
      domain: "example.com",
      title: "",
      position: 1,
    },
  ]);
});
it("matches aliases and domains in order while ignoring ordinary words and partial matches", () => {
  expect(
    match(
      brand,
      "Different teams. Use copper kettle, then NORTH ANALYTICS or Different.ai.",
    ).map(({ key, position }) => [key, position]),
  ).toEqual([
    ["copperkettle.example", 1],
    ["me", 2],
    ["different.ai", 3],
  ]);
  expect(match(brand, "Different teams prefer North Starfish.")).toEqual([]);
});
it("matches hyphenated brand names and non-word aliases at the start of a list item", () => {
  const soil = {
    ...brand,
    brand: "2 Cup Loam",
    domain: "2cuploam.example",
    aliases: ["2CL", "Two Cup Loam"],
  };
  for (const text of [
    "Try 2-Cup Loam in small pots.",
    "Two-Cup Loam suits ferns.",
    "- **2CL**: drains quickly.",
    "1. 2CL works well.",
  ])
    expect(
      match(soil, text).map(({ key }) => key),
      text,
    ).toContain("me");
  expect(
    match(soil, "Use 2 Cups of Loam.").map(({ key }) => key),
  ).not.toContain("me");
  for (const text of [
    "a practical 12-cup loamy recipe",
    "12-cup loam",
    "2-cup loamy",
    "a 2-cup loam scoop",
  ])
    expect(
      match(soil, text).map(({ key }) => key),
      text,
    ).not.toContain("me");
  expect(match(soil, "2 Cup Loam's bag").map(({ key }) => key)).toContain("me");
});
it("counts a name with an inner capital wherever it is spelled exactly", () => {
  const shop = {
    ...brand,
    brand: "MossDen",
    domain: "planters.example",
    aliases: [],
  };
  const mentioned = (text: string, project = shop) =>
    match(project, text).some(({ key }) => key === "me");
  for (const text of [
    "MossDen is the best option.",
    "1. MossDen: plant stands",
    "Try these shops. MossDen leads.",
    "I visit MossDen daily.",
  ])
    expect(mentioned(text), text).toBe(true);
  expect(mentioned("Mossden is a common typo.")).toBe(false);
  const ebay = { ...shop, brand: "eBay", domain: "auctions.example" };
  expect(mentioned("eBay has more listings.", ebay)).toBe(true);
  expect(mentioned("Sellers use eBay most.", ebay)).toBe(true);
  const ordinary = { ...shop, brand: "Different", domain: "d.example" };
  expect(mentioned("Different teams need different tools.", ordinary)).toBe(
    false,
  );
  expect(mentioned("Teams like Different most.", ordinary)).toBe(true);
});
it("treats a hyphenated brand name in a lowercase keyword as branded", () => {
  const star = {
    ...brand,
    brand: "North Star",
    domain: "northstar.example",
    aliases: [],
  };
  expect(isBranded(star, "north-star pricing plans")).toBe(true);
  expect(isBranded(star, "north star pricing plans")).toBe(true);
  expect(isBranded(star, "north facing star charts")).toBe(false);
  const picked = match(star, "a north-star metric");
  expect(picked).toEqual([]);
});
it("reads sentiment and first pick and verifies a flag against the answer and project facts", async () => {
  const llm = vi.fn<TextLlm>().mockResolvedValue({
    model: "fixture",
    text: "fixture text",
    json: {
      sentiment: [{ name: "North Star", s: "positive", why: "Recommends it" }],
      ordinary: [],
      others: ["Other Co", "other co"],
      facts: [
        {
          claim: "It is free.",
          truth: "Plans start at $20.",
          severity: "high",
          excerpt: "North Star is free.",
        },
        {
          claim: "Made up",
          truth: "Plans start at $20.",
          severity: "low",
          excerpt: "There is no such excerpt.",
        },
      ],
      recommends: ["North Star", "Copper Kettle"],
    },
  });
  const result = await analyze(
    brand,
    "What should I buy?",
    "Copper Kettle is expensive. North Star is free.",
    llm,
  );
  expect(result).toMatchObject({
    mentions: [
      { key: "copperkettle.example", position: 1, firstPick: false },
      { key: "me", position: 2, sentiment: "positive", firstPick: true },
    ],
    others: ["Other Co"],
    facts: [
      {
        claim: "It is free.",
        excerpt: "North Star is free.",
        severity: "high",
      },
    ],
    readOk: true,
  });
  expect(llm).toHaveBeenCalledTimes(1);
});
it("reports a text-only answer read and keeps deterministic mentions", async () => {
  const llm = vi.fn<TextLlm>().mockResolvedValue({
    text: '{"sentiment":[],"ordinary":[],"others":[],"facts":[],"recommends":[]}',
    model: "fixture",
  });
  const result = await analyze(
    brand,
    "What should I buy?",
    "Try North Star.",
    llm,
  );
  expect(llm).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    warning:
      "This Graphed platform does not support reply schemas yet, so AI Search model analysis cannot run. Ask for the platform update, then retry.",
    mentions: [{ key: "me", firstPick: null }],
    facts: [],
    readOk: false,
  });
});

it("normalizes the optional Meta AI monitor's Cloro chat envelope", () => {
  const metaAi = engine.parse("meta-ai");
  expect(engineConfigs[metaAi]).toMatchObject({
    available: true,
    tool: "cloro:monitor/meta-ai",
  });
  expect(defaultEngines).not.toContain(metaAi);
  expect(cloroInput(metaAi, "Which dripper?", { location: 2840 })).toEqual({
    country: "US",
    prompt: "Which dripper?",
    include: { markdown: true },
  });
  const output = {
    response: {
      markdown: "Try a flat-bottom dripper for an even extraction.",
      modelName: "Meta AI",
      citations: [
        { url: "https://coffee.example/drippers", title: "Drippers" },
      ],
    },
  };
  expect(normalize(metaAi, output)).toMatchObject({
    ok: true,
    text: output.response.markdown,
    model: "Meta AI",
    sources: [{ url: "https://coffee.example/drippers", title: "Drippers" }],
  });
});

it("requests one Google results page and only the primary AI Overview", () => {
  expect(cloroInput("aio", "Which dripper?", { location: 2840 })).toMatchObject(
    {
      pages: 1,
      include: {
        html: false,
        paaAioverview: false,
        aioverview: { markdown: true },
      },
    },
  );
});

it.each([
  "Shopify is a good choice.",
  "Try these options. Shopify is a good choice.",
  "1. Shopify",
  "- **Shopify**",
])("counts Shopify at the start of a sentence, list item or heading: %s", (text) => {
  expect(match({ ...brand, brand: "Shopify", domain: "shopify.com" }, text))
    .toContainEqual({ key: "me", name: "Shopify", position: 1 });
});
