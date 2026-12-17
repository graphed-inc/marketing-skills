import type { PluginContext } from "@graphed/cloud-sdk";
import { z } from "zod";
import { cleanDomain, matchesDomain } from "./market.js";

export const location = z.literal([
  2840, 2826, 2124, 2036, 2276, 2250, 2724, 2528, 2380, 2484, 2076, 2356, 2554,
]);
export const language = z.enum(["en", "es", "de", "fr", "nl", "it", "pt"]);
export const countries: Record<z.output<typeof location>, string> = {
  2840: "US",
  2826: "GB",
  2124: "CA",
  2036: "AU",
  2276: "DE",
  2250: "FR",
  2724: "ES",
  2528: "NL",
  2380: "IT",
  2484: "MX",
  2076: "BR",
  2356: "IN",
  2554: "NZ",
};

export const domain = z
  .string()
  .transform(cleanDomain)
  .pipe(
    z
      .string()
      .max(253)
      .regex(
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
      ),
  );
const label = z.string().trim().min(1).max(120);
export const competitor = z.strictObject({ name: label, domain });
const competitors = z
  .array(competitor)
  .max(6)
  .refine(
    (items) =>
      new Set(items.map((item) => item.domain)).size === items.length &&
      new Set(items.map((item) => item.name.toLowerCase())).size ===
        items.length,
    "Competitors must have distinct names and domains",
  );
export const settings = z.strictObject({
  domain: domain.default("example.com"),
  brand: z.string().trim().max(120).default(""),
  competitors: competitors.default([]),
  location: location.default(2840),
  language: language.default("en"),
});
export type AiSearchSettings = z.output<typeof settings>;
export type AiSearchContext = PluginContext<typeof settings>;

export const defaultProjectId = "default";
export const entityId = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/);
export const runId = z.string().trim().min(1).max(200);
export const projectInput = z.strictObject({
  projectId: entityId.default(defaultProjectId),
});
export const engine = z.enum([
  "chatgpt",
  "aio",
  "aimode",
  "gemini",
  "copilot",
  "meta-ai",
  "perplexity",
  "claude",
]);
export type Engine = z.output<typeof engine>;
export const defaultEngines: Engine[] = [
  "chatgpt",
  "aio",
  "aimode",
  "gemini",
  "copilot",
];
export const engines = z
  .array(engine)
  .min(1)
  .max(engine.options.length)
  .refine(
    (items) => new Set(items).size === items.length,
    "Choose each engine once",
  );
export const siteFields = { domain, location, language };
export const brandFields = {
  brand: label,
  aliases: z.array(label).max(20).default([]),
  competitors,
  about: z.string().trim().max(2000).default(""),
  facts: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
  topics: z.array(label).max(20).default([]),
};
export const sourceFields = {
  gscSite: z.string().trim().min(1).max(500).nullable().default("auto"),
  ga4Property: z.string().trim().min(1).max(200).nullable().default("auto"),
};
export const projectFields = z.strictObject({
  ...siteFields,
  ...brandFields,
  ...sourceFields,
  engines: engines.default(defaultEngines),
  dailyCreditLimit: z.number().int().min(1).max(100_000).default(200),
  schedule: z.enum(["off", "weekly"]).default("off"),
});
export const projectRow = projectFields.extend({ id: entityId });
export type Project = z.output<typeof projectRow>;

export function distinctFromBrand(
  project: Pick<Project, "brand" | "domain" | "competitors" | "aliases">,
) {
  const names = [project.brand, ...project.aliases].map((name) =>
    name.toLowerCase(),
  );
  return project.competitors.every(
    (item) =>
      !matchesDomain(item.domain, project.domain) &&
      !matchesDomain(project.domain, item.domain) &&
      !names.includes(item.name.toLowerCase()),
  );
}

const validCompetitors = competitors.refine(
  (items) => items.length >= 2,
  "Add at least two competitors",
);
export const createProjectInput = projectFields
  .extend({
    projectId: entityId.refine(
      (id) => id !== defaultProjectId,
      "Choose a new project ID",
    ),
    competitors: validCompetitors,
    location: location.optional(),
    language: language.optional(),
  })
  .refine(distinctFromBrand, "Competitors must be distinct from the brand");
export const updateProjectInput = projectInput.extend({
  domain: domain.optional(),
  brand: label.optional(),
  location: location.optional(),
  language: language.optional(),
  competitors: validCompetitors.optional(),
  aliases: brandFields.aliases.unwrap().optional(),
  about: brandFields.about.unwrap().optional(),
  facts: brandFields.facts.unwrap().optional(),
  topics: brandFields.topics.unwrap().optional(),
  gscSite: sourceFields.gscSite.unwrap().optional(),
  ga4Property: sourceFields.ga4Property.unwrap().optional(),
  engines: engines.optional(),
  dailyCreditLimit: projectFields.shape.dailyCreditLimit.unwrap().optional(),
  schedule: projectFields.shape.schedule.unwrap().optional(),
});

export const prompt = z.strictObject({
  text: z.string().trim().min(8).max(500),
  topic: z.string().trim().max(120).default(""),
  funnel: z.enum(["top", "middle", "bottom"]).default("middle"),
  source: z.enum(["keyword", "written", "gsc", "manual"]).default("manual"),
  volume: z
    .number()
    .int()
    .nonnegative()
    .max(2_147_483_647)
    .nullable()
    .default(null),
  active: z.boolean().default(true),
});
export type PromptInput = z.output<typeof prompt>;
export const promptRow = prompt.extend({ id: entityId });
export type Prompt = z.output<typeof promptRow>;
export const addPromptsInput = projectInput.extend({
  prompts: z.array(prompt).min(1).max(500),
});
export const removePromptsInput = projectInput.extend({
  promptIds: z.array(entityId).min(1).max(500),
});
export const pausePromptInput = projectInput.extend({
  promptId: entityId,
  active: z.boolean().default(false),
});
export const historyInput = projectInput.extend({
  days: z.number().int().min(1).max(365).default(30),
  runId: runId.optional(),
  engine: engine.optional(),
});
export const pageInput = {
  limit: z.number().int().min(1).max(500).default(50),
  offset: z.number().int().min(0).max(100_000).default(0),
};
export const estimateInput = projectInput.extend({
  prompts: z.number().int().min(0).max(10_000).optional(),
  engines: engines.optional(),
});
