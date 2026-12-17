import { describe, expect, it } from "vitest";
import type { DraftInput } from "../draft.js";
import { draftPlan, parseDraft } from "../draft.js";
import { settings } from "../inputs.js";

const links = [
  {
    url: "https://larder.example/blog/a-26-hour-bean-soup",
    anchor: "a 26 hour bean soup",
    section: "Why Soup Travels Well",
  },
  {
    url: "https://larder.example/store/single-serve-soup-sachet",
    anchor: "single serve soup sachet",
    section: "Packing the Jar",
  },
];
const intro = {
  title: "Office Soup Lunches",
  slug: "office-soup-lunches",
  metaDescription: "Make soup on Sunday and carry it to work in a jar.",
  excerpt: "Pick a soup that keeps, pack it in a jar and reheat it at work.",
  markdown:
    "A jar of soup is lunch with nothing left to decide. Larder Soup Mix provides small teams with simple lunches—like dried soups that have 310 calories per serving with roasted garlic, fiber, and plant protein.",
};
const opening = `## Why Soup Travels Well

Soup tastes better after a night in the fridge, whether it had a 12-hour or a 36-hour rest. A wide jar cools quickly and fits next to a laptop.

See how it works in practice: read about [a 26 hour bean soup](https://larder.example/blog/a-26-hour-bean-soup) before you buy a bigger pot.

The steps covered in this guide answer three questions: Which soups keep? Which jar should I buy? How do I reheat it?`;

const input: DraftInput = {
  keyword: "office soup lunches",
  language: "en",
  brandName: "Larder Soup Mix",
  product: "Larder Soup Mix dried soups",
  domain: "larder.example",
  profile: settings.parse({}).voice,
  brief: {
    intent: "informational",
    angle: "Cook once and carry lunch in a jar",
    targetWords: 1500,
    outline: [
      { h2: "Why Soup Travels Well", h3: [] },
      { h2: "Packing the Jar", h3: [] },
      { h2: "Reheating at Work", h3: [] },
    ],
    competitors: [],
    questions: [],
    terms: ["jar", "reheat", "leftovers"],
    titles: ["Office Soup Lunches"],
    metaOptions: ["Make soup on Sunday and carry it to work in a jar."],
    links: { inbound: [], outbound: links },
  },
};

function parse(
  overrides: Partial<DraftInput> = {},
  introduction = intro.markdown,
) {
  const draftInput = { ...input, ...overrides };
  return parseDraft(draftInput, [
    { ...intro, markdown: introduction },
    opening,
    ...input.brief.outline.slice(1).map(
      ({ h2 }) => `## ${h2}\n\nLeave a finger of space under the lid.`,
    ),
    { markdown: "Cook on Sunday.", faq: [] },
  ]);
}

describe("draft editorial checks", () => {
  it("flags unsupported brand quantities and ingredients without removing the copy", () => {
    const draft = parse();
    expect(draft.markdown).toContain("310 calories per serving");
    expect(draft.warnings).toContain('Verify product claim: "310 calories per serving"');
    expect(draft.warnings).toContainEqual(expect.stringMatching(/^Verify product claim: .*roasted garlic/));
    expect(draft.warnings).not.toContain('Verify product claim: "26 hour"');
    expect(draft.warnings).not.toContain('Verify product claim: "36-hour"');
  });

  it("keeps the serving quantity, price and ingredients grounded in supplied facts", () => {
    const draft = parse(
      {
        product: "Larder Soup Mix is made with roasted garlic and plant protein.",
        brief: {
          ...input.brief,
          facts: ["Larder Soup Mix delivers 310 kcal per serving and costs $9 per pack."],
        },
      },
      "Larder Soup Mix contains roasted garlic, plant protein, and turmeric. It delivers 310 calories per serving and prevents headaches. It costs $9 per pack and comes in 14-serving packs.",
    );
    expect(draft.warnings.filter((warning) => warning.startsWith("Verify product claim:"))).toEqual([
      'Verify product claim: "turmeric"',
      'Verify product claim: "prevents headaches"',
      'Verify product claim: "14-serving"',
    ]);
  });

  it("flags only product facts, not generic food phrases", () => {
    const claims = parse().warnings.filter((warning) =>
      warning.startsWith("Verify product claim:"),
    );
    expect(claims).toEqual([
      'Verify product claim: "310 calories per serving"',
      'Verify product claim: "roasted garlic"',
    ]);
  });

  it("flags a quantity when the brief only supports a qualified version", () => {
    const draft = parse({
      brief: { ...input.brief, facts: ["Up to 310 calories per serving."] },
    });
    expect(draft.warnings).toContain('Verify product claim: "310 calories per serving"');
  });

  it("strips the article outline sentence and retains the review warning", () => {
    const draft = parse();
    expect(draft.markdown).not.toContain("The steps covered in this guide");
    expect(draft.markdown).toContain("a 12-hour or a 36-hour rest");
    expect(draft.warnings).toContainEqual(expect.stringMatching(/Removed .* meta-prose .*needs review/));
  });

  it("flags the labeled read-about sentence and keeps its assigned link", () => {
    const draft = parse();
    expect(draft.placedLinks).toContainEqual(links[0]);
    expect(draft.warnings).toContainEqual(
      expect.stringMatching(/^Review internal link wording: .*See how it works in practice: read about/),
    );
  });

  it("tells section writers to ground product facts and weave links into prose", () => {
    const sections = draftPlan(input).filter(({ part }) => part === "sections");
    expect(sections.length).toBeGreaterThan(0);
    for (const { request } of sections) {
      const prompt = request.messages[0]?.content;
      expect(prompt).toContain("Use only product facts supplied");
      expect(prompt).toContain("into an existing sentence");
      expect(prompt).toContain("exact descriptive anchor");
    }
  });

  it.each([
    "This post covers what to cook.",
    "The storage advice this article addresses is relevant to small kitchens.",
    "In the sections below, you will find a shopping list.",
    "We’ll explore jars and lids.",
  ])("removes outline wording while keeping adjacent advice: %s", (outline) => {
    const draft = parse({}, `${outline} Leave a finger of space under the lid.`);
    expect(draft.markdown).toMatch(/^Leave a finger of space under the lid\./);
    expect(draft.markdown).not.toContain(outline);
  });

  it("keeps a description or excerpt that is only meta-prose", () => {
    const draft = parseDraft(input, [
      {
        ...intro,
        markdown: "Leave a finger of space under the lid.",
        metaDescription: "This guide explains how to carry soup to work.",
        excerpt: "This article covers office lunches. Cool the pot quickly.",
      },
      ...input.brief.outline.map(
        ({ h2 }) => `## ${h2}\n\nLeave a finger of space under the lid.`,
      ),
      { markdown: "Cook on Sunday.", faq: [] },
    ]);
    expect(draft.metaDescription).toBe(
      "This guide explains how to carry soup to work.",
    );
    expect(draft.excerpt).toBe("Cool the pot quickly.");
    expect(draft.warnings).toContain(
      "Removed 1 meta-prose sentence(s). This draft needs review.",
    );
  });

  it.each([
    ["420 mg potassium per serving", "contains 420 mg zinc per serving", "420 mg zinc"],
    ["420 mg potassium and 18 g fiber", "provides 18 g of potassium", "18 g of potassium"],
    ["Potassium: 420 mg", "contains zinc at 420 mg", "zinc at 420 mg"],
    ["420 mg potassium per serving", "contains 420mg of added potassium per serving", null],
    ["Potassium: 420 mg", "contains 420 mg potassium per serving", null],
    ["420 mg potassium, 18 g fiber", "delivers 18 grams of fiber for long meetings", null],
    ["420 mg vitamin K", "contains 420 mg of vitamin E", "420 mg of vitamin E"],
    ["18 g fiber", "has 18 g of oat fiber", null],
    ["420 mg potassium", "delivers 420 mg in each pouch", null],
    ["Each 75 g pouch is resealable.", "comes in a 75 g bag", null],
  ])("checks what an amount describes: %s / %s", (fact, claim, flagged) => {
    const draft = parse(
      { brief: { ...input.brief, facts: [fact] } },
      `Larder Soup Mix ${claim}.`,
    );
    expect(
      draft.warnings.filter(
        (warning) =>
          warning.startsWith("Verify product claim:") && /\d ?m?g/.test(warning),
      ),
    ).toEqual(flagged ? [`Verify product claim: "${flagged}"`] : []);
  });
});
