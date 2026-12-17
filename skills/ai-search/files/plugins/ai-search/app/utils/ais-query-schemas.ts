import { z } from "zod";
import { engine, projectRow, prompt } from "../../inputs";
import { setupUpdate } from "../../setup";

const brandScore = z.object({
  key: z.string(),
  name: z.string(),
  answers: z.number(),
  mentions: z.number(),
  visibility: z.number(),
  sov: z.number(),
  position: z.number().nullable(),
  cited: z.number(),
  firstPicks: z.number(),
});
const citationDomain = z.object({
  domain: z.string(),
  answers: z.number(),
  withBrand: z.number(),
  competitorOnly: z.number(),
});
const usageRow = z.object({
  calls: z.number(),
  billedMicros: z.number().nullable(),
  llmCalls: z.number(),
  estimatedCalls: z.number(),
});
const planTarget = z.discriminatedUnion("section", [
  z.object({
    section: z.literal("prompts"),
    query: z.object({ run: z.string(), prompt: z.string(), text: z.string() }),
  }),
  z.object({
    section: z.literal("citations"),
    query: z.object({ run: z.string(), domain: z.string() }),
  }),
  z.object({
    section: z.literal("facts"),
    query: z.object({ run: z.string(), truth: z.string() }),
  }),
]);

export const checkEstimate = z.object({
  prompts: z.number(),
  engines: z.array(engine),
  credits: z.number(),
  toolCredits: z.number(),
  aiCredits: z.number(),
  maxCredits: z.number(),
  llmCalls: z.number(),
  spentToday: z.number(),
  remainingToday: z.number(),
});

// Validate the fields used by the UI. Query handlers can also return metadata
// for the CLI and other consumers.
export const aisQuerySchemas = {
  answers: z.array(
    z.object({
      runId: z.string(),
      engine,
      capturedAt: z.string(),
      ok: z.boolean(),
      text: z.string(),
      error: z.string().nullable(),
      warning: z.string().optional(),
      sources: z.array(z.object({ title: z.string(), url: z.string() })),
    }),
  ),
  citations: z.object({
    domains: z.array(citationDomain),
    outreach: z.array(citationDomain),
    urls: z.array(
      z.object({
        url: z.string(),
        domain: z.string(),
        title: z.string(),
        answers: z.number(),
        engines: z.array(z.string()),
      }),
    ),
  }),
  competitors: z.object({
    brands: z.array(brandScore),
    discovered: z.array(z.object({ brand: z.string(), answers: z.number() })),
  }),
  estimate: checkEstimate,
  facts: z.array(
    z.object({
      runId: z.string(),
      promptId: z.string(),
      promptText: z.string(),
      engine,
      claim: z.string(),
      truth: z.string(),
      severity: z.enum(["high", "medium", "low"]),
      excerpt: z.string(),
    }),
  ),
  overview: z.object({
    days: z.number(),
    answers: z.number(),
    factFlags: z.number(),
    brands: z.array(brandScore),
    engines: z.array(
      z.object({ name: z.string(), brands: z.array(brandScore) }),
    ),
    trend: z.array(
      z.object({
        capturedAt: z.string().nullable(),
        brands: z.array(brandScore),
      }),
    ),
    rivalWins: z.array(
      z.object({
        promptId: z.string(),
        promptText: z.string(),
        answers: z.number(),
      }),
    ),
  }),
  plan: z.object({
    runId: z.string().nullable(),
    rows: z.array(
      z.object({
        title: z.string(),
        why: z.string(),
        impact: z.number(),
        target: planTarget,
      }),
    ),
  }),
  project: projectRow,
  prompts: z.object({
    engines: z.array(engine),
    rows: z.array(
      z.object({
        id: z.string(),
        text: z.string(),
        topic: z.string(),
        funnel: prompt.shape.funnel.unwrap(),
        volume: z.number().nullable(),
        active: z.boolean(),
        cells: z.array(
          z.object({
            engine,
            position: z.number().nullable(),
            runId: z.string().nullable(),
            status: z.enum(["no-answer", "named", "not-named"]),
          }),
        ),
      }),
    ),
  }),
  "run-status": z
    .object({
      answered: z.number(),
      attempted: z.number(),
      summary: z.object({ budgetStopped: z.boolean() }).nullable(),
    })
    .nullable(),
  setup: setupUpdate,
  "setup-sources": z.object({
    sites: z.array(z.string()),
    properties: z.array(z.object({ value: z.string(), label: z.string() })),
    suggestedSite: z.string(),
    suggestedProperty: z.string(),
  }),
  traffic: z.object({
    days: z.number(),
    ga4: z.object({
      connected: z.boolean(),
      landingAvailable: z.boolean(),
      sources: z.array(z.object({ name: z.string(), sessions: z.number() })),
      landing: z.array(z.object({ path: z.string(), sessions: z.number() })),
    }),
    gsc: z.object({
      connected: z.boolean(),
      pagesAvailable: z.boolean(),
      questions: z.array(
        z.object({
          query: z.string(),
          clicks: z.number(),
          impressions: z.number(),
          position: z.number().nullable(),
        }),
      ),
    }),
    pages: z.array(
      z.object({
        path: z.string(),
        url: z.string().nullable(),
        cited: z.number(),
        aiSessions: z.number(),
        googleClicks: z.number(),
        googleImpressions: z.number(),
      }),
    ),
  }),
  usage: z.object({
    knownBilledCredits: z.number(),
    unpricedCalls: z.number(),
    llmCalls: z.number(),
    tools: z.array(usageRow.extend({ tool: z.string() })),
    runs: z.array(usageRow.extend({ runId: z.string() })),
  }),
};
