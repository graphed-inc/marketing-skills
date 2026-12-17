import { describe, expect, it } from "vitest";
import type { Llm } from "../brief.js";
import { estimate } from "../budget.js";
import {
  createDraft,
  draftContext,
  draftPlan,
  parseDraft,
} from "../draft.js";
import { assignDraftLinks } from "../draft-links.js";
import { settings } from "../inputs.js";
import { z } from "zod";
import { modelReply } from "./fixtures.js";

const questions = [
  "Which month is best for repotting?",
  "How big should the new pot be?",
  "Why do leaves droop after repotting?",
];

const input = {
  keyword: "repotting houseplants",
  language: "en",
  brandName: "Fernhouse",
  product: "Fernhouse Leafy Loam potting soil",
  profile: settings.parse({
    voice: {
      audience: "People in small flats who keep a few houseplants on a shelf",
    },
  }).voice,
  brief: {
    intent: "Show people with houseplants how to move one into a new pot.",
    angle: "Repot on a kitchen table and leave most of the old soil in place.",
    targetWords: 1800,
    outline: [
      { h2: "Introduction to Repotting", h3: [] },
      {
        h2: "What Repotting Needs",
        h3: ["Pot size", "Drainage", "Loam", "Tools"],
      },
      { h2: "Before You Start", h3: ["Checking the roots", "Watering first"] },
      { h2: "Moving the Plant", h3: ["Loosening the root ball"] },
      { h2: "The First Month", h3: ["Finding the light"] },
      { h2: "Why Roots Need Air", h3: ["Emptying the saucer"] },
    ],
    competitors: [],
    questions,
    terms: ["potting soil", "drainage hole", "root ball", "saucer"],
    titles: ["How to Repot a Houseplant"],
    metaOptions: ["Pick a pot, loosen the roots and water once."],
    links: { outbound: [], inbound: [] },
  },
};

const intro = {
  title: "How to Repot a Houseplant",
  slug: "how-to-repot-a-houseplant",
  metaDescription: "Pick a pot, loosen the roots and water once.",
  excerpt: "Move a houseplant into a new pot on the kitchen table.",
  markdown:
    "A plant that dries out a day after watering has run out of room. This guide will cover the move from start to finish.",
};
const opening = `## Introduction to Repotting

Repotting asks for more than a bigger pot. The roots need loose soil and a way for water to leave.

This section walks you through the signs that a plant is ready.`;
// Every assigned H3 is missing, although the H2 opening has usable copy.
const components = `## What Repotting Needs

Lay out a pot one size larger, a square of mesh, fresh soil and a spoon before you lift the plant. Cover the drainage hole so soil stays in and water can still leave. Work over a tray, because dry soil travels further than you expect, and keep a damp cloth nearby for the leaves.`;
const remaining = [
  "## Before You Start\n\nSlide the plant out and look for roots that circle the pot. Let's explore the best practices for a dry plant.",
  "## Moving the Plant\n\nHold the stem near the soil and tip the pot sideways.",
  "## The First Month\n\nKeep the plant in the spot it already knows.",
  "## Why Roots Need Air\n\nWet soil with no gaps leaves roots with nothing to breathe.",
];
const ending = {
  markdown: "Choose the pot first and leave the old soil where it is.",
  faq: questions.map((question) => ({
    question,
    answer: "Look at the roots before you decide.",
  })),
};

describe("draft structure", () => {
  it("reports every brief H3 omitted from the final article", () => {
    const draft = parseDraft(input, [intro, opening, components, ...remaining, ending]);
    for (const heading of input.brief.outline.flatMap(({ h3 }) => h3)) {
      expect(draft.markdown).not.toContain(`### ${heading}\n`);
      expect(draft.warnings).toContainEqual(
        expect.stringMatching(
          new RegExp(`${heading}.*missing H3.*needs review`, "i"),
        ),
      );
    }
  });

  it("names missing H3s in one repair and clears their warnings when repaired", async () => {
    const section = input.brief.outline[1];
    if (!section) throw new Error("Missing fixture section");
    const single = {
      ...input,
      brief: {
        ...input.brief,
        targetWords: 350,
        outline: [section],
        questions: [],
      },
    };
    const repaired = [
      `## ${section.h2}`,
      ...section.h3.flatMap((heading) => [
        `### ${heading}`,
        "Put a little fresh soil in first and set the plant at its old depth. Fill the sides with a spoon and tap the pot twice so the gaps close.",
      ]),
    ].join("\n\n");
    const cleanIntro = { ...intro, markdown: "Check the pot before you buy soil." };
    const requests: Parameters<Llm>[0][] = [];
    const draft = await createDraft(single, async (request) => {
      requests.push(request);
      return modelReply(request, [cleanIntro, components, repaired][requests.length - 1] ?? "");
    });
    expect(requests).toHaveLength(3);
    const repairPrompt = requests[2]?.messages.at(-1)?.content;
    for (const heading of section.h3) {
      expect(repairPrompt).toContain(`${heading}: missing H3`);
      expect(draft.markdown).toContain(`### ${heading}\n`);
    }
    expect(draft.warnings).toEqual([]);
  });

  it("strips article-about-itself sentences while preserving nearby copy", () => {
    const draft = parseDraft(input, [intro, opening, components, ...remaining, ending]);
    expect(opening).toContain("This section walks you through");
    expect(draft.markdown).not.toContain("This section walks you through");
    expect(draft.markdown).not.toContain("Let's explore the best practices");
    expect(draft.markdown).toContain(
      "Repotting asks for more than a bigger pot",
    );
    expect(draft.warnings).toContainEqual(
      expect.stringMatching(/removed.*meta-prose.*needs review/i),
    );
  });

  it("briefs every call on the brand, product and angle and bans meta-prose", () => {
    for (const { part, request } of draftPlan(input)) {
      expect(draftContext(request)).toContain(input.brandName);
      expect(draftContext(request)).toContain(input.product);
      expect(draftContext(request)).toContain(input.brief.angle);
      expect(request.messages[0]?.content).toContain("Do not invent claims");
      expect(request.messages[0]?.content).toContain("This section");
      if (part === "sections") {
        expect(request.messages[0]?.content).toContain("exact");
        expect(request.messages[0]?.content).toContain(
          "name the brand or product naturally",
        );
      }
    }
  });

  it("assigns relevant stored pages and validates the links actually placed", () => {
    const pages = [
      {
        url: "https://example.test/repotting",
        title: "Repotting",
        clicks: 30,
        sources: ["sitemap"] as const,
      },
      {
        url: "https://example.test/drainage",
        title: "Drainage",
        clicks: 20,
        sources: ["gsc"] as const,
      },
      {
        url: "https://example.test/finding-light",
        title: "Finding light",
        clicks: 15,
        sources: ["sitemap"] as const,
      },
      {
        url: "https://example.test/air-roots",
        title: "Air roots",
        clicks: 10,
        sources: ["gsc"] as const,
      },
      {
        url: "https://example.test/policy",
        title: "Privacy policy",
        clicks: 500,
        sources: ["sitemap"] as const,
      },
    ].map((page) => ({ ...page, sources: [...page.sources] }));
    const section = input.brief.outline[0]?.h2 ?? "";
    const withPages = {
      ...input,
      domain: "example.test",
      ownUrl: "/repotting-houseplants",
      pages,
      brief: {
        ...input.brief,
        links: {
          inbound: [],
          outbound: [
            { url: "p1", anchor: "Unresolved page", section },
            {
              url: "https://other.example/repotting",
              anchor: "External page",
              section,
            },
            {
              url: "https://example.test/repotting-houseplants/",
              anchor: "This article",
              section,
            },
          ],
        },
      },
    };
    const sectionRequests = draftPlan(withPages).filter(
      ({ part }) => part === "sections",
    );
    const context = z.object({
      internalLinks: z.array(
        z.object({ url: z.string(), anchor: z.string(), section: z.string() }),
      ),
    });
    const assigned = sectionRequests.map(
      ({ request }) =>
        context.parse(JSON.parse(draftContext(request))).internalLinks,
    );
    expect(
      assigned
        .flat()
        .map(({ url }) => url)
        .sort(),
    ).toEqual(
      pages
        .slice(0, 4)
        .map(({ url }) => url)
        .sort(),
    );
    expect(assigned[1]).toEqual([
      {
        url: "https://example.test/drainage",
        anchor: "Drainage",
        section: "What Repotting Needs",
      },
    ]);
    expect(assigned.every((links) => links.length <= 2)).toBe(true);
    const crowded = ["Pot size", "Drainage", "Tools"].map((title) => ({
      url: `https://example.test/${title.toLowerCase().replace(" ", "-")}`,
      title,
      clicks: 10,
      sources: ["sitemap" as const],
    }));
    expect(assignDraftLinks({ ...withPages, pages: crowded }).links).toHaveLength(2);

    const sparseReplies = input.brief.outline.map(
      ({ h2 }) => `## ${h2}\n\nCheck the pot first.`,
    );
    const omissions = parseDraft(withPages, [
      intro,
      ...sparseReplies,
      ending,
    ]);
    expect(omissions.placedLinks.length).toBeLessThan(3);
    expect(omissions.warnings).toContainEqual(
      expect.stringMatching(/internal links.*needs review/i),
    );

    const sectionReplies = input.brief.outline.map(({ h2 }, index) =>
      [
        `## ${h2}`,
        ...(assigned[index] ?? []).map(
          ({ anchor, url }) => `Read [${anchor}](${url}).`,
        ),
        "Check the pot first.",
      ].join("\n\n"),
    );
    const draft = parseDraft(withPages, [
      intro,
      ...sectionReplies,
      ending,
    ]);
    expect(draft.placedLinks).toEqual(expect.arrayContaining(assigned.flat()));
    expect(draft.placedLinks).toHaveLength(4);
    expect(
      draft.warnings.filter((warning) => warning.includes("internal links")),
    ).toEqual([]);
    for (const { anchor, url } of draft.placedLinks)
      expect(draft.markdown).toContain(`[${anchor}](${url})`);
  });

  it("estimates within 20% of what a six-section draft of this size was billed", () => {
    const { draft } = estimate(100, 0, draftPlan(input));
    expect(draft.credits).toBeGreaterThanOrEqual(1.9083 * 0.8);
    expect(draft.credits).toBeLessThanOrEqual(1.9083 * 1.2);
    expect(draft.maxCredits).toBeGreaterThan(draft.credits);
  });
});
