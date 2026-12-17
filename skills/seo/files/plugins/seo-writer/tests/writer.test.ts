import type { WarehouseValue } from "@graphed/cloud-sdk";
import type { BriefInput, Llm } from "../brief.js";
import { readVoice } from "../brief-shared.js";
import { expect, it } from "vitest";
import { z } from "zod";
import { createBrief, normalizeSerp, readSerp } from "../brief.js";
import {
  assembleDraft,
  createDraft,
  draftPlan,
  draftContext,
  validateDraftPart,
} from "../draft.js";
import { introTokenLimit } from "../draft-shared.js";
import { extractHeadings, readSitemap, selectLinks } from "../pages.js";
import { pushDraft } from "../cms.js";
import { estimateRequestMicros } from "../ai-cost.js";
import { estimate, fitsDailyBudget } from "../budget.js";
import { initialSetup, setupTransition } from "../setup.js";
import { settings } from "../inputs.js";
import saveProfile from "../actions/save-profile.js";
import { queueKeywords } from "../sources.js";
import { organicSerp, rankingHtml, briefResponse, briefReply, modelReply } from "./fixtures.js";

it("normalizes organic results and PAA and reads headings best effort", async () => {
  expect(normalizeSerp(organicSerp)).toEqual({
    organic: [
      { url: "https://rival.example/crm", title: "CRM guide", position: 1 },
    ],
    questions: ["How do plumbers track leads?"],
  });
  expect(extractHeadings(rankingHtml)).toEqual([
    { level: 2, text: "Lead tracking & follow-up" },
    { level: 3, text: "When to call" },
  ]);
  const serp = await readSerp(
    { keyword: "plumber crm", location: 2840, language: "en" },
    async (tool, input) => {
      expect(tool).toBe("dataforseo:serp.google.organic.live.advanced");
      expect(input).toEqual({
        query: "plumber crm",
        locationCode: 2840,
        languageCode: "en",
        depth: 10,
        load_async_ai_overview: false,
        calculate_rectangles: false,
      });
      return organicSerp;
    },
    async () => {
      throw new Error("Page unavailable");
    },
  );
  expect(serp.organic[0]?.headings).toEqual([]);
});

it("grounds a structured brief in SERP evidence and allowlisted links", async () => {
  const serp = await readSerp(
    { keyword: "plumber crm", location: 2840, language: "en" },
    async () => organicSerp,
    async () => ({ status: 200, body: rankingHtml }),
  );
  const profile = settings.parse({}).voice;
  const brief = await createBrief(
    {
      keyword: "plumber crm",
      language: "en",
      profile,
      serp,
      pages: [
        {
          url: "https://home.example/crm",
          title: "CRM guide",
          clicks: 10,
          sources: ["gsc"],
        },
      ],
    },
    async ({ messages, maxTokens }) => {
      expect(maxTokens).toBe(2048);
      expect(messages[1]?.content).toContain("Lead tracking & follow-up");
      expect(messages[1]?.content).toContain("How do plumbers track leads?");
      return {
        text: "Unusable provider text",
        json: briefReply(),
        model: "fixture",
      };
    },
  );
  expect(brief.outline[0]?.h2).toBe("Lead tracking");
  expect(brief.competitors[0]).toMatchObject({
    url: "https://rival.example/crm",
    title: "CRM guide",
    position: 1,
  });
  expect(brief.links.outbound).toEqual([
    {
      url: "https://home.example/crm",
      anchor: "CRM guide",
      section: "Lead tracking",
    },
  ]);
  expect(brief.warnings).toEqual(
    expect.arrayContaining([expect.stringContaining("Dropped 1 outbound links")]),
  );
  expect(brief.links.inbound).toHaveLength(1);
});

it("follows sitemap indexes, filters off-site URLs and caps the inventory", async () => {
  const urls = await readSitemap(
    "home.example",
    "https://home.example/index.xml",
    async (url) => {
      expect(new URL(url).hostname).toBe("home.example");
      return {
        status: 200,
        body: url.endsWith("index.xml")
          ? "<sitemapindex><sitemap><loc>https://home.example/posts.xml</loc></sitemap><sitemap><loc>https://other.example/posts.xml</loc></sitemap></sitemapindex>"
          : "<urlset><url><loc>https://other.example/skip</loc></url>" +
            Array.from(
              { length: 505 },
              (_, index) =>
                "<url><loc>https://home.example/page-" + index + "</loc></url>",
            ).join("") +
            "</urlset>",
      };
    },
  );
  expect(urls).toHaveLength(500);
  expect(urls[0]).toBe("https://home.example/page-0");
});

it("scores relevant pages deterministically with clicks as a signal", () => {
  const pages = [
    {
      url: "https://home.example/privacy",
      title: "Privacy",
      clicks: 900,
      sources: [],
    },
    { url: "https://home.example/crm", title: "CRM", clicks: 4, sources: [] },
    {
      url: "https://home.example/plumber-crm",
      title: "Plumber CRM",
      clicks: 100,
      sources: [],
    },
  ];
  expect(
    selectLinks("plumber crm", ["lead tracking"], pages).map(({ url }) => url),
  ).toEqual(["https://home.example/plumber-crm", "https://home.example/crm"]);
});

const link = {
  url: "https://home.example/crm",
  anchor: "CRM guide",
  section: "Lead tracking",
};
const developedCopy =
  "Record each callback and decide who owns it before the next visit starts. "
    .repeat(20)
    .trim();
const article = {
  title: "CRM for Plumbers!",
  metaDescription: "Useful description ".repeat(20).trim(),
  excerpt: "A practical guide.",
  markdown:
    "## Lead tracking\n\nFollow the CRM guide. Read the CRM guide again.",
  faq: [
    {
      question: "How do plumbers track leads?",
      answer: "Track each lead in one place.",
    },
  ],
};

it("assembles the draft with one link, a bounded meta description and an FAQ", async () => {
  const brief = {
    ...briefResponse,
    links: { outbound: [link, link], inbound: [] },
  };
  let calls = 0;
  const result = await createDraft(
    {
      keyword: "plumber crm",
      language: "en",
      brief,
      profile: settings.parse({}).voice,
    },
    async (request) => {
      const { messages, maxTokens, model } = request;
      calls++;
      expect(maxTokens).toBeGreaterThan(0);
      expect(model).toBe(
        calls === 2 ? "anthropic/claude-haiku-4.5" : undefined,
      );
      expect(messages[1]?.content).toContain("Lead tracking");
      return modelReply(request,
        calls === 1
          ? {
              ...article,
              slug: "crm-for-plumbers",
              markdown: "Track incoming leads.",
            }
          : calls === 2
            ? {
                sections: [
                  [
                    `Read the CRM guide. ${developedCopy}`,
                    `Follow up within a day. ${developedCopy}`,
                  ],
                ],
              }
            : { markdown: "Keep a record of each call.", faq: article.faq },
      );

    },
  );
  expect(calls).toBe(3);
  expect(result.markdown).toContain("Follow up within a day.");
  expect(result.slug).toBe("crm-for-plumbers");
  expect(result.metaDescription.length).toBeLessThanOrEqual(160);
  expect(
    result.markdown.match(/\]\(https:\/\/home\.example\/crm\)/g),
  ).toHaveLength(1);
  expect(result.markdown).toContain(
    "## FAQ\n\n### How do plumbers track leads?",
  );
});

it.each(["ghost", "wordpress"] as const)(
  "sends only a draft write to %s",
  async (cms) => {
    const draft = assembleDraft("plumber crm", article, [link], []);
    const result = await pushDraft(
      cms,
      "cms",
      draft,
      [link.url],
      async (connection, path, init) => {
        expect(connection).toBe("cms");
        expect(init?.method).toBe("POST");
        expect(path).toBe(
          cms === "ghost" ? "/ghost/api/admin/posts/" : "/wp-json/wp/v2/posts",
        );
        const expected = {
          title: "CRM for Plumbers!",
          slug: "crm-for-plumbers",
          status: "draft",
        };
        const body = JSON.parse(init?.body ?? "");
        if (cms === "ghost") {
          expect(body).toMatchObject({
            posts: [
              {
                ...expected,
                html: expect.stringContaining(
                  '<a href="https://home.example/crm">',
                ),
                meta_description: draft.metaDescription,
                custom_excerpt: draft.excerpt,
              },
            ],
          });
          return {
            status: 201,
            body: '{"posts":[{"id":"123","url":"https://home.example/crm-for-plumbers/","status":"draft"}]}',
          };
        }
        expect(body).toMatchObject({
          ...expected,
          content: expect.stringContaining(
            '<a href="https://home.example/crm">',
          ),
          excerpt: draft.excerpt,
        });
        return {
          status: 201,
          body: '{"id":123,"link":"https://home.example/?p=123","status":"draft"}',
        };
      },
    );
    expect(result.id).toBe("123");
  },
);

it("estimates credits and rejects work beyond the daily limit", () => {
  const result = estimate(100, 990_000);
  expect(result).toMatchObject({
    brief: {
      toolCredits: 0.2,
      aiCredits: 0.094,
      credits: 0.294,
      maxCredits: 0.5362,
      llmCalls: 1,
      aiEstimated: true,
    },
    draft: { credits: 2.3927, maxCredits: 7.3642, llmCalls: 10 },
    voice: { credits: 0.0381, maxCredits: 0.0558, llmCalls: 1 },
    remainingToday: 1,
  });
  expect(fitsDailyBudget(100, 990_000, 12_000)).toBe(false);
  expect(fitsDailyBudget(100, 990_000, 10_000)).toBe(true);
});

it("requires ordered setup, preserves pending attempts and gates completion", () => {
  const start = initialSetup(settings.parse({}));
  expect(() =>
    setupTransition(start, { ...start, step: "keywords" }),
  ).toThrow();
  const voice = setupTransition(start, { ...start, step: "voice" });
  const pending = setupTransition(voice, {
    ...voice,
    pending: "voice-attempt",
  });
  expect(pending.pending).toBe("voice-attempt");
  expect(() =>
    setupTransition(pending, { ...pending, pending: "different" }),
  ).toThrow();
  const brief = { ...start, step: "brief" as const };
  expect(() => setupTransition(brief, { ...brief, step: "draft" })).toThrow();
  const draft = { ...start, step: "draft" as const };
  expect(() => setupTransition(draft, { ...draft, step: null })).toThrow();
});

it("queues only selected source keywords and snapshots their metrics", () => {
  const source = [
    {
      keyword: "plumber crm",
      volume: 120,
      kd: 12,
      intent: "commercial",
      cpc: 2.5,
    },
  ];
  for (const sourceType of ["list", "shortlist"] as const) {
    expect(
      queueKeywords(
        { source: sourceType, keywords: [" Plumber CRM ", "plumber crm"] },
        source,
      ),
    ).toEqual([
      {
        keyword: "plumber crm",
        metrics: { volume: 120, kd: 12, intent: "commercial", cpc: 2.5 },
      },
    ]);
    expect(() =>
      queueKeywords({ source: sourceType, keywords: ["missing"] }, source),
    ).toThrow();
  }
});

it("does not insert a later link inside a longer existing anchor", () => {
  const other = {
    url: "https://home.example/guide",
    anchor: "guide",
    section: "Lead tracking",
  };
  const result = assembleDraft(
    "plumber crm",
    { ...article, markdown: "## Lead tracking\n\nOpen the CRM guide now." },
    [link, other],
    [],
  );
  expect(result.markdown).toContain("[CRM guide](https://home.example/crm)");
  expect(result.placedLinks).toEqual([link]);
  expect(result.markdown).not.toContain("[CRM [guide]");
});

it("can resume setup after the confirmed brief and draft complete", () => {
  const start = initialSetup(settings.parse({}));
  const voice = setupTransition(start, { ...start, step: "voice" });
  const cms = setupTransition(voice, { ...voice, step: "cms" });
  const keywords = setupTransition(cms, { ...cms, step: "keywords" });
  const brief = setupTransition(keywords, {
    ...keywords,
    step: "brief",
    values: {
      ...keywords.values,
      selection: '{"source":"shortlist","keywords":["plumber crm"]}',
    },
  });
  const pending = setupTransition(brief, {
    ...brief,
    pending: "brief-attempt",
  });
  expect(() =>
    setupTransition(pending, {
      ...pending,
      step: "draft",
      pending: undefined,
      values: {
        ...pending.values,
        briefId: "client-supplied",
      },
    }),
  ).toThrow();
  const completedBrief = {
    ...pending,
    values: { ...pending.values, briefId: "stored-brief" },
  };
  const draft = setupTransition(completedBrief, {
    ...completedBrief,
    step: "draft",
    pending: undefined,
  });
  const completedDraft = {
    ...draft,
    values: { ...draft.values, draftId: "stored-draft" },
  };
  expect(
    setupTransition(completedDraft, { ...completedDraft, step: null }),
  ).toMatchObject({
    step: null,
    values: { briefId: "stored-brief", draftId: "stored-draft" },
  });
});

it("reports a rejected CMS create without repeating the write", async () => {
  const draft = assembleDraft("plumber crm", article, [], []);
  let calls = 0;
  await expect(
    pushDraft(
      "wordpress",
      "cms",
      draft,
      [],
      async (_connection, _path, init) => {
        calls++;
        expect(init?.method).toBe("POST");
        return { status: 401, body: "private provider message" };
      },
    ),
  ).rejects.toThrow("CMS draft creation failed (HTTP 401)");
  expect(calls).toBe(1);
});

it("writes a six-section brief in eight planned AI calls", async () => {
  const outline = Array.from({ length: 6 }, (_, i) => ({
    h2: `Stage ${i + 1}`,
    h3: [i === 0 ? "Intake checklist" : `Example ${i + 1}`],
  }));
  const outbound = outline.map(({ h2 }, i) => ({
    section: h2,
    anchor: `guide ${i + 1}`,
    url: `https://home.example/guide-${i + 1}`,
  }));
  const question = "What belongs in an intake checklist?";
  const brief = {
    ...briefResponse,
    outline,
    questions: [question],
    links: { outbound, inbound: [] },
  };
  let calls = 0;
  const draft = await createDraft(
    {
      keyword: "plumber crm",
      language: "en",
      brief,
      profile: settings.parse({}).voice,
    },
    async (request) => {
      const { maxTokens, messages } = request;
      expect(maxTokens).toBeGreaterThan(0);
      const section = outline[calls - 1];
      const link = outbound[calls - 1];
      if (section && link) {
        const context = z
          .object({
            outline: z.array(
              z.object({ h2: z.string(), h3: z.array(z.string()) }),
            ),
            questions: z.array(z.string()),
            internalLinks: z.array(z.object({ url: z.string() })),
            profile: z.object({ brandVoice: z.string() }),
          })
          .parse(JSON.parse(messages[1]?.content ?? ""));
        expect(context.outline).toEqual([section]);
        expect(context.internalLinks).toEqual(
          calls <= 4 ? [{ url: link.url }] : [],
        );
        expect(context.profile.brandVoice).toBe(
          "Clear, practical and specific.",
        );
        expect(context.questions).toEqual(calls === 1 ? [question] : []);
      }
      calls++;
      return modelReply(
        request,
        section && link
          ? `## ${section.h2}\n\nRead the ${link.anchor}. ${developedCopy}\n\n### ${section.h3[0]}\n\nKeep a record of the handoff. ${developedCopy}`
          : calls === 1
            ? { title: article.title, slug: "crm-for-plumbers", metaDescription: article.metaDescription, excerpt: article.excerpt, markdown: "Make each handoff clear." }
            : { markdown: "Make each handoff clear.", faq: [{ question, answer: "Record the handoff." }] },
      );
    },
  );
  expect(calls).toBe(8);
  expect(draft.markdown.match(/^## /gm)?.length).toBeGreaterThanOrEqual(6);
  expect(draft.placedLinks).toEqual(outbound.slice(0, 4));
  for (const target of outbound.slice(0, 4)) {
    expect(draft.markdown.split(target.url)).toHaveLength(2);
    expect(draft.markdown).toContain(
      `## ${target.section}\n\nRead the [${target.anchor}](${target.url}).`,
    );
  }
  for (const { h3 } of outline)
    expect(draft.markdown).toContain(`### ${h3[0]}`);
  const plan = draftPlan({
    keyword: "plumber crm",
    language: "en",
    profile: settings.parse({}).voice,
    brief,
  });
  for (const { part, request } of plan) {
    if (part === "sections") {
      expect(request.messages[0]?.content).toContain("Return only Markdown.");
      continue;
    }
    expect(request.messages[0]?.content).toContain(
      "Fit the JSON response within the token limit.",
    );
    expect(request.schema?.type).toBe("object");
  }
  expect(draft.markdown).toContain("## FAQ");
  expect(
    estimate(
      100,
      0,
      plan.map(({ request }) => request),
    ).draft,
  ).toMatchObject({
    llmCalls: 8,
    aiEstimated: true,
  });
});

it("groups overflow headings into the final section call at the ten-call cap", async () => {
  const outline = Array.from({ length: 18 }, (_, index) => ({
    h2: `Stage ${index + 1}`,
    h3: [],
  }));
  const brief = { ...briefResponse, outline, questions: [] };
  let calls = 0;
  const draft = await createDraft(
    {
      keyword: "plumber crm",
      language: "en",
      brief,
      profile: settings.parse({}).voice,
    },
    async (request) => modelReply(
      request,
      calls++ === 0
        ? { ...article, slug: "crm-for-plumbers" }
        : outline
            .slice(calls - 2, calls === 10 ? undefined : calls - 1)
            .map(({ h2 }) => `## ${h2}\n\nRecord the handoff. ${developedCopy}`)
            .join("\n\n"),
    ),
  );
  expect(calls).toBe(10);
  expect(draft.markdown.match(/^## Stage /gm)).toHaveLength(18);
  expect(
    draftPlan({
      keyword: "plumber crm",
      language: "en",
      profile: settings.parse({}).voice,
      brief,
    }),
  ).toHaveLength(10);
});

it("keeps the saved schedule when a caller only updates the writer profile", () => {
  const input = { profile: { brandVoice: "Direct and conversational." } };
  expect(saveProfile.input.parse(input)).not.toHaveProperty("dailyDrafts");
  expect(saveProfile.input.parse({ ...input, dailyDrafts: 0 })).toHaveProperty(
    "dailyDrafts",
    0,
  );
});

it("does not retry a structured ending rejected by the platform", async () => {
  const input = {
    keyword: "plumber crm",
    language: "en",
    profile: settings.parse({}).voice,
    brief: { ...briefResponse, outline: [{ h2: "Lead tracking", h3: [] }] },
  };
  let endings = 0;
  await expect(createDraft(input, async (request) => {
    if (request.schema?.required && Array.isArray(request.schema.required) && request.schema.required.includes("faq")) {
      endings++;
      throw new Error("The reply was cut off at maxTokens");
    }
    if (request.schema) return modelReply(request, { ...article, slug: "leads" });
    return modelReply(request, `## Lead tracking\n\n${developedCopy.repeat(3)}`);
  })).rejects.toThrow("cut off at maxTokens");
  expect(endings).toBe(1);
});

it("repairs semantically incomplete FAQs within the original token limit", async () => {
  const faq = [
    ...article.faq,
    { question: "Which pot size fits?", answer: "One size larger." },
    { question: "When can I water?", answer: "After the soil settles." },
  ];
  const input = {
    keyword: "repotting houseplants",
    language: "en",
    profile: settings.parse({}).voice,
    brief: {
      ...briefResponse,
      questions: faq.map(({ question }) => question),
      links: { outbound: [], inbound: [] },
    },
  };
  const ending = draftPlan(input).find(({ part }) => part === "ending");
  if (!ending) throw new Error("Missing ending request");
  expect(() =>
    validateDraftPart(
      { markdown: "Check the new pot. ".repeat(51), faq },
      draftContext(ending.request),
      "ending",
    ),
  ).toThrow("Conclusion must be at most 120 words");
  // A slightly long conclusion is not worth a paid repair.
  expect(() =>
    validateDraftPart(
      { markdown: "Check the new pot. ".repeat(35), faq },
      draftContext(ending.request),
      "ending",
    ),
  ).not.toThrow();

  const sectionCopy = "Cover the drainage hole with a square of mesh.";
  const calls: Parameters<Llm>[0][] = [];
  const draft = await createDraft(input, async (request) => {
    calls.push(request);
    const replies: WarehouseValue[] = [
      { ...article, slug: "repotting", markdown: "Make a plan." },
      { sections: [[`${sectionCopy} ${developedCopy}`, `Measure the root ball. ${developedCopy}`]] },
      { markdown: "Adjust the plan as needed.", faq: faq.slice(1) },
      { markdown: "Adjust the plan as needed.", faq },
    ];
    return modelReply(request, replies[calls.length - 1] ?? "");
  });
  expect(draft.markdown).toContain(
    "## Conclusion\n\nAdjust the plan as needed.",
  );
  const original = calls[2];
  const repair = calls[3];
  expect(original).toEqual(ending.request);
  expect(original?.maxTokens).toBeGreaterThan(introTokenLimit);
  expect(JSON.stringify(original?.messages)).toContain(
    "Which pot size fits?",
  );
  expect(original?.messages[0]?.content).toContain(
    "Write only the conclusion (at most 120 words) and the FAQ answers. Do not repeat or rewrite the earlier sections.",
  );
  expect(JSON.stringify(original?.messages)).not.toContain(sectionCopy);
  expect(repair?.maxTokens).toBe(original?.maxTokens);
  expect(repair?.messages.at(-1)?.content).toMatch(
    /did not answer all brief questions/i,
  );
  expect(repair).not.toEqual(original);
  const estimates = estimate(100, 0, calls.slice(0, 3));
  expect(estimates.draft.maxCredits * 10_000).toBeGreaterThanOrEqual(
    calls.reduce((total, request) => total + estimateRequestMicros(request), 0),
  );
});

it("grounds a section prompt in the assigned points, brief and saved voice", () => {
  const input = {
    keyword: "watering houseplants",
    language: "en",
    brandName: "Fernhouse",
    profile: settings.parse({
      voice: {
        brandVoice: "Fernhouse growers write with short, direct sentences.",
        audience: "People with their first houseplant",
        cta: "Print the Fernhouse Watering Card",
      },
    }).voice,
    brief: {
      ...briefResponse,
      angle: "Check the soil before every watering",
      outline: [
        {
          h2: "Dry soil",
          h3: ["Finger test"],
          points: ["Press a finger into the top layer"],
        },
      ],
      facts: ["The oak planter holds 3 liters and has one drainage hole"],
      entities: ["Watering Card"],
      questions: ["How often should I water a fern?"],
    },
  };
  const section = draftPlan(input).find(({ part }) => part === "sections");
  if (!section) throw new Error("Missing section request");
  const prompt = draftContext(section.request);
  for (const detail of [
    input.keyword,
    input.brandName,
    input.profile.brandVoice,
    input.profile.audience,
    input.profile.cta,
    input.brief.angle,
    ...input.brief.outline.flatMap(({ points }) => points),
    ...input.brief.facts,
    ...input.brief.entities,
    ...input.brief.questions,
  ])
    expect(prompt).toContain(detail);
});

it("repairs only the group with hollow H2 and H3 bodies", async () => {
  const input = {
    keyword: "repotting houseplants",
    language: "en",
    profile: settings.parse({}).voice,
    brief: {
      ...briefResponse,
      targetWords: 900,
      outline: [
        { h2: "Why Roots Need Air", h3: [] },
        { h2: "Moving the Plant", h3: ["Loose soil"] },
        { h2: "Care After Repotting", h3: [] },
      ],
      questions: [],
      links: { outbound: [], inbound: [] },
    },
  };
  const plan = draftPlan(input);
  const hollow = {
    sections: [["Here's what you need to know.", "Add soil."]],
  };
  const calls: Parameters<Llm>[0][] = [];
  const developed =
    "Loosen the outer roots and add fresh soil around every side. ".repeat(
      18,
    );
  const replies: WarehouseValue[] = [
    { ...article, slug: "repotting" },
    { sections: [[developed]] },
    hollow,
    { sections: [[developed, developed]] },
    { sections: [[developed]] },
  ];
  const draft = await createDraft(input, async (request) => {
    calls.push(request);
    return modelReply(request, replies[calls.length - 1] ?? "");
  });
  expect(calls).toHaveLength(5);
  expect(calls.map(draftContext)).toEqual([
    ...plan.slice(0, 3).map(({ request }) => draftContext(request)),
    plan[2] && draftContext(plan[2].request),
    plan[3] && draftContext(plan[3].request),
  ]);
  const feedback = calls[3]?.messages.at(-1)?.content;
  expect(feedback).toMatch(
    /Moving the Plant.*6 words.*target \d+ words/,
  );
  expect(feedback).toMatch(/Loose soil.*2 words.*target \d+ words/);
  expect(draft.markdown).toContain("## Care After Repotting");
  expect(draft.markdown).not.toContain("Here's what you need to know.");
});

it("never reserves more output than the platform accepts", () => {
  const plan = draftPlan({
    keyword: "repotting houseplants",
    language: "en",
    profile: settings.parse({}).voice,
    brief: {
      ...briefResponse,
      targetWords: 5000,
      outline: briefResponse.outline.slice(0, 1),
    },
  });
  const limits = plan.map(({ request }) => request.maxTokens);
  expect(Math.max(...limits.map((limit) => limit ?? 0))).toBe(4096);
});

it("scales section word targets and prices the actual request limits", () => {
  const input = {
    keyword: "repotting houseplants",
    language: "en",
    profile: settings.parse({}).voice,
    brief: briefResponse,
  };
  const short = draftPlan({
    ...input,
    brief: { ...input.brief, targetWords: 600 },
  });
  const long = draftPlan({
    ...input,
    brief: { ...input.brief, targetWords: 1800 },
  });
  const context = z.object({
    outline: z.array(z.object({ bodyWords: z.array(z.number()) })),
  });
  const targets = (request: Parameters<Llm>[0]) =>
    context.parse(JSON.parse(draftContext(request))).outline[0]?.bodyWords;
  const small = short[1]?.request;
  const large = long[1]?.request;
  if (!small || !large) throw new Error("Missing section request");
  expect(targets(small)).toEqual([219, 219]);
  expect(targets(large)).toEqual([750, 750]);
  expect(small.maxTokens).toBe(759);
  expect(large.maxTokens).toBe(2352);
  const price = (plan: typeof short) => estimate(100, 0, plan).draft;
  expect(long.map(({ request }) => request.model ?? null)).toEqual([
    null,
    ...long.slice(1, -1).map(() => "anthropic/claude-haiku-4.5"),
    null,
  ]);
  expect(price(long).credits).toBeGreaterThan(price(short).credits);
  expect(price(long).maxCredits).toBeGreaterThan(price(long).credits);
  expect(price(long).maxCredits).toBeGreaterThan(price(short).maxCredits);
});

it("keeps known links across heading variations and fills empty outbound suggestions", async () => {
  const input: BriefInput = {
    keyword: "plumber crm",
    language: "en",
    profile: settings.parse({}).voice,
    serp: { organic: [], questions: [] },
    pages: [
      {
        url: "https://home.example/crm",
        title: "CRM guide",
        clicks: 10,
        sources: ["gsc"],
      },
    ],
  };
  const expected = {
    url: "https://home.example/crm",
    anchor: "CRM guide",
    section: "Lead tracking",
  };
  for (const outbound of [
    [{ url: "p1", anchor: "CRM guide", section: "lead tracking?" }],
    [],
  ]) {
    const brief = await createBrief(input, async (request) =>
      modelReply(request, { ...briefReply(), links: { outbound, inbound: [] } }));
    expect(brief.links.outbound).toEqual([expected]);
    expect(
      assembleDraft(input.keyword, article, brief.links.outbound, [])
        .placedLinks,
    ).toEqual([expected]);
  }
});

it("uses the brief's meta options and concrete takeaways in the intro request", () => {
  const meta = "Pick a pot one size up and settle the roots in fresh soil.";
  const [intro] = draftPlan({
    keyword: "repotting houseplants",
    language: "en",
    profile: settings.parse({}).voice,
    brief: { ...briefResponse, metaOptions: [meta] },
  });
  if (!intro) throw new Error("Missing intro");
  expect(draftContext(intro.request)).toContain(meta);
  expect(intro.request.messages[0]?.content).toMatch(
    /most specific brief meta option.*concrete takeaways/,
  );
});

it("keeps relevant brand pages available when the keyword misses their titles and paths", async () => {
  const input: BriefInput = {
    keyword: "repotting houseplants",
    brandName: "Leafy Loam",
    language: "en",
    profile: settings.parse({}).voice,
    serp: { organic: [], questions: [] },
    pages: [
      {
        url: "https://home.example/products/leafy-loam",
        title: "Leafy Loam",
        clicks: 10,
        sources: ["sitemap"],
      },
    ],
  };
  const section = {
    h2: "Choose a potting soil",
    h3: [],
    points: ["Explain where Leafy Loam fits"],
  };
  const brief = await createBrief(input, async (request) => {
    expect(request.messages[1]?.content).toContain('"code":"p1"');
    return modelReply(request, {
      ...briefReply(),
      outline: [section],
      links: {
        outbound: [{ url: "p1", anchor: "Leafy Loam", section: section.h2 }],
        inbound: [],
      },
    });
  });
  expect(brief.links.outbound).toEqual([
    {
      url: "https://home.example/products/leafy-loam",
      anchor: "Leafy Loam",
      section: section.h2,
    },
  ]);
});

it("keeps a section whose repair is still short and records a warning", async () => {
  const input = {
    keyword: "repotting houseplants",
    language: "en",
    profile: settings.parse({}).voice,
    brief: {
      ...briefResponse,
      targetWords: 1200,
      outline: [
        {
          h2: "What Repotting Needs",
          h3: ["Pot size", "Drainage", "Soil", "Tools"],
        },
      ],
      questions: [],
      links: { outbound: [], inbound: [] },
    },
  };
  const words = (count: number, word: string) =>
    Array.from({ length: count }, () => word).join(" ");
  // The repair lengthens the H3 bodies but shortens the opening.
  const first = [44, 31, 29, 33, 30].map((count, index) =>
    words(count, index ? "second" : "first"),
  );
  const repair = [15, 52, 56, 51, 53].map((count) => words(count, "repair"));
  const replies: WarehouseValue[] = [
    { ...article, slug: "repotting" },
    { sections: [first] },
    { sections: [repair] },
  ];
  const calls: Parameters<Llm>[0][] = [];
  const draft = await createDraft(input, async (request) => {
    calls.push(request);
    return modelReply(request, replies[calls.length - 1] ?? "");
  });
  expect(calls).toHaveLength(3);
  // The longer copy of each part wins: the original opening, the repaired H3s.
  expect(draft.markdown).toContain(first[0]);
  expect(draft.markdown).toContain(repair[1]);
  expect(draft.markdown).not.toContain("second");
  expect(draft.warnings).toEqual([
    expect.stringMatching(/^What Repotting Needs: 44 words/),
    expect.stringMatching(/^Pot size: 52 words/),
    expect.stringMatching(/^Drainage: 56 words/),
    expect.stringMatching(/^Soil: 51 words/),
    expect.stringMatching(/^Tools: 53 words/),
  ]);
});

it.each([true, false])(
  "keeps usable brief repair items and rejects an unusable outline (%s)",
  async (usable) => {
    const heading = {
      h2: "Lead tracking",
      h3: ["Routing", "routing", ""],
      points: ["Send leads to sales", ""],
    };
    const link = {
      url: "p1",
      anchor: "See the integration manual",
      section: heading.h2,
    };
    let calls = 0;
    const result = createBrief(
      {
        keyword: "plumber crm",
        language: "en",
        profile: settings.parse({}).voice,
        serp: { organic: [], questions: [] },
        pages: [
          {
            url: "https://home.example/crm",
            title: "CRM guide",
            clicks: 10,
            sources: ["gsc"],
          },
        ],
      },
      async (request) => {
        calls++;
        return modelReply(request, {
          ...briefReply(),
          outline: usable ? [heading, heading] : [{ ...heading, h2: "" }],
          terms: ["sales", "Sales", ""],
          questions: ["Which CRM?", ""],
          facts: ["A lead needs an owner", ""],
          titles: ["CRM guide", ""],
          metaOptions: ["A practical guide", ""],
          links: {
            outbound: [
              ...Array.from({ length: 22 }, (_, index) => ({
                ...link,
                url: `p${index + 2}`,
              })),
              link,
              link,
              { ...link, anchor: "" },
            ],
            inbound: [{ ...link, url: "p300" }],
          },
        });
      },
    );
    if (usable) {
      await expect(result).resolves.toMatchObject({
        outline: [
          { h2: heading.h2, h3: ["Routing"], points: ["Send leads to sales"] },
        ],
        terms: ["sales"],
        questions: ["Which CRM?"],
        facts: ["A lead needs an owner"],
        titles: ["CRM guide"],
        metaOptions: ["A practical guide"],
        links: {
          outbound: [{ ...link, url: "https://home.example/crm" }],
          inbound: [],
        },
        warnings: expect.arrayContaining([expect.stringContaining("Dropped")]),
      });
    } else {
      await expect(result).rejects.toThrow(/outline/);
    }
    expect(calls).toBe(2);
  },
);

it.each([true, false])(
  "keeps usable FAQ repair items and rejects an unusable conclusion (%s)",
  async (usable) => {
    const key = "How do plumbers track leads?";
    const input = {
      keyword: "plumber crm",
      language: "en",
      profile: settings.parse({}).voice,
      brief: {
        ...briefResponse,
        outline: [{ h2: "Lead tracking", h3: [] }],
        questions: [key, "Can I export leads?"],
      },
    };
    const row = { question: key, answer: "Log every call in your CRM." };
    let endings = 0;
    const result = createDraft(input, async (request) => {
      const context = JSON.parse(draftContext(request));
      if (context.questions && !context.outline) endings++;
      const reply: WarehouseValue = context.outline
        ? { sections: [["Track the lead. ".repeat(450)]] }
        : context.questions
          ? {
              markdown: usable ? "Keep your lead records current." : "",
              faq: [
                row,
                row,
                { question: "Outside the brief", answer: "No" },
                { question: "Can I export leads?", answer: "" },
              ],
            }
          : {
              title: "Lead tracking",
              metaDescription: "A practical guide",
              excerpt: "Track leads",
              markdown: "Start tracking leads.",
              slug: "leads",
            };
      return modelReply(request, reply);
    });
    if (usable) {
      const draft = await result;
      expect(draft.markdown).toContain(row.answer);
      expect(draft.markdown).not.toContain("Outside the brief");
      expect(draft.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining("Dropped 3")]),
      );
    } else {
      await expect(result).rejects.toThrow(/markdown/);
    }
    expect(endings).toBe(2);
  },
);

it.each([true, false])(
  "keeps draft bodies in their assigned positions after a mixed repair (%s)",
  async (usable) => {
    const input = {
      keyword: "plumber crm",
      language: "en",
      profile: settings.parse({}).voice,
      brief: {
        ...briefResponse,
        outline: [
          { h2: "Lead tracking", h3: ["Routing leads", "Closing leads"] },
        ],
        questions: [],
      },
    };
    let sectionCalls = 0;
    const result = createDraft(input, async (request) => {
      const context = JSON.parse(draftContext(request));
      const opening = "Record the details. ".repeat(100).trim();
      const closing = "Schedule the follow-up. ".repeat(100).trim();
      const reply: WarehouseValue = context.outline
        ? {
            sections:
              ++sectionCalls && usable ? [[opening, null, closing]] : [[null]],
          }
        : {
            title: "Lead tracking",
            metaDescription: "A practical guide",
            excerpt: "Track leads",
            markdown: "Start tracking leads.",
            slug: "leads",
          };
      return modelReply(request, reply);
    });
    if (usable) {
      const draft = await result;
      expect(draft.markdown).toMatch(
        /### Closing leads\n\nSchedule the follow-up/,
      );
      expect(draft.markdown).not.toContain("### Routing leads");
      expect(draft.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining("Dropped 1")]),
      );
    } else {
      await expect(result).rejects.toThrow(/sections/);
    }
    expect(sectionCalls).toBe(2);
  },
);

it("keeps Markdown copy under assigned headings across one targeted repair", async () => {
  const input = {
    keyword: "plumber crm",
    language: "en",
    profile: settings.parse({}).voice,
    brief: {
      ...briefResponse,
      targetWords: 600,
      outline: [{ h2: "Lead Tracking", h3: ["Route calls", "Follow up"] }],
      questions: [],
      links: { outbound: [], inbound: [] },
    },
  };
  const routing =
    "Assign one owner to each incoming call and log the digits before transfer. "
      .repeat(24)
      .trim();
  const extra = "Keep the call log available to your weekend staff.";
  const original = [
    "\x60\x60\x60markdown",
    "## lead tracking!",
    "### ROUTE CALLS?",
    `${routing}\n\n#### Extra advice\n\n${extra}`,
    "\x60\x60\x60",
  ].join("\n\n");
  const repairedOpening =
    "Build a consistent process for answering and recording incoming calls. "
      .repeat(10)
      .trim();
  const followup = "Set a callback time and confirm who owns the next action. "
    .repeat(10)
    .trim();
  const calls: Parameters<Llm>[0][] = [];
  const replies: WarehouseValue[] = [
    { ...article, slug: "leads" },
    original,
    `## Lead Tracking\n\n${repairedOpening}\n\n### Route calls\n\n${developedCopy}\n\n### Follow up\n\n${followup}`,
  ];
  const result = await createDraft(input, async (request) => {
    calls.push(request);
    return modelReply(request, replies[calls.length - 1] ?? "");
  });
  expect(calls).toHaveLength(3);
  expect(calls[1]?.messages[0]?.content).toContain("### Route calls");
  const feedback = calls[2]?.messages.at(-1)?.content;
  expect(feedback).toContain("Lead Tracking");
  expect(feedback).toContain("Follow up");
  expect(feedback).not.toContain("Route calls");
  expect(result.markdown).toContain(
    `## Lead Tracking\n\n${repairedOpening}\n\n### Route calls\n\n${routing}\n\n${extra}\n\n### Follow up\n\n${followup}`,
  );
  expect(result.warnings).toContainEqual(
    expect.stringContaining("Extra advice"),
  );
});

it("validates the parsed homepage voice", () => {
  const voice = {
    brandVoice: "Use plain language.",
    audience: "First-time plant owners",
  };
  expect(readVoice(voice)).toEqual(voice);
});

it("keeps a usable section when the model cannot answer its repair request", async () => {
  const input = {
    keyword: "plumber crm",
    language: "en",
    profile: settings.parse({}).voice,
    brief: {
      ...briefResponse,
      questions: [],
      links: { outbound: [], inbound: [] },
    },
  };
  const opening = "Keep your incoming calls organized.";
  let calls = 0;
  const draft = await createDraft(input, async (request) => {
    switch (++calls) {
      case 1:
        return modelReply(request, { ...article, slug: "leads" });
      case 2:
        return { text: `## Lead tracking\n\n${opening}`, model: "fixture" };
      default:
        throw new Error("The model is unavailable");
    }
  });
  expect(calls).toBe(3);
  expect(draft.markdown).toContain(opening);
  expect(draft.warnings).toContainEqual(
    expect.stringMatching(/When to call: missing/),
  );
});

it("recovers prose from an incomplete JSON wrapper without saving JSON syntax", async () => {
  const input = {
    keyword: "plumber crm",
    language: "en",
    profile: settings.parse({}).voice,
    brief: {
      ...briefResponse,
      questions: [],
      links: { outbound: [], inbound: [] },
    },
  };
  const opening = "Keep your incoming calls organized.";
  let calls = 0;
  const draft = await createDraft(input, async (request) =>
    modelReply(request, ++calls === 1
      ? { ...article, slug: "leads" }
      : '\x60\x60\x60json\n{"sections":[[' + JSON.stringify(opening) + ","),
  );
  expect(calls).toBe(3);
  expect(draft.markdown).toContain(`## Lead tracking\n\n${opening}`);
  expect(draft.markdown).not.toContain('{"sections"');
  expect(draft.warnings).toContainEqual(
    expect.stringMatching(/When to call: missing/),
  );
});
