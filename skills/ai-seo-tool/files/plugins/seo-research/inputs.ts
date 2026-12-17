import type { PluginContext } from "@graphed/cloud-sdk";
import { z } from "zod";
import { cleanDomain } from "./market.js";

export const location = z.literal([
  2840, 2826, 2124, 2036, 2276, 2250, 2724, 2528, 2380, 2484, 2076, 2356, 2554,
]);
export const language = z.enum(["en", "es", "de", "fr", "nl", "it", "pt"]);
const market = { location: location.optional(), language: language.optional() };
export type Market = {
  location: z.output<typeof location>;
  language: z.output<typeof language>;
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
export const competitors = z.array(domain).max(6);
export const keyword = z.string().trim().toLowerCase().min(1).max(200);
export const keywords = z.array(keyword).max(50);

export const settings = z.strictObject({
  domain: domain.default("example.com"),
  competitors: competitors.default([]),
  location: location.default(2840),
  language: language.default("en"),
  trackedKeywords: keywords.optional(),
  weeklyAudit: z.boolean().default(false),
});
export type SeoSettings = z.output<typeof settings>;
export type SeoContext = PluginContext<typeof settings>;

export const defaultProjectId = "default";
export const entityId = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/);
export const projectScope = { projectId: entityId.default(defaultProjectId) };
export const projectInput = z.strictObject(projectScope);
export const projectName = z.string().trim().min(1).max(120);
export const projectDetails = {
  about: z.string().trim().max(2000),
  brandTerms: keywords,
  gscSite: z.string().trim().min(1).max(500).nullable(),
  ga4Property: z.string().trim().min(1).max(200).nullable(),
};
export const projectFields = {
  name: projectName,
  domain,
  competitors,
  location,
  language,
};
export const createProjectInput = z.strictObject({
  projectId: entityId.refine(
    (id) => id !== defaultProjectId,
    "Choose a new project ID",
  ),
  ...projectFields,
  competitors: competitors.optional(),
  ...market,
});
export const updateProjectInput = z
  .strictObject({ ...projectFields, ...projectDetails })
  .partial()
  .extend(projectScope);
export const trackKeywordsInput = projectInput.extend({
  keywords: z.array(keyword).min(1).max(500),
});

export const overviewInput = z.strictObject({
  ...projectScope,
  domain: domain.optional(),
  ...market,
});
export const keywordInput = z.strictObject({
  seed: keyword,
  ...projectScope,
  domain: domain.optional(),
  ...market,
  limit: z.number().int().min(1).max(1000).default(300),
});
const gapDomains = {
  ...projectScope,
  domain: domain.optional(),
  competitors: competitors.min(1).optional(),
};
const hasCompetitor = (input: { domain?: string; competitors?: string[] }) =>
  input.competitors === undefined ||
  input.competitors.some((value) => value !== input.domain);
const competitorError = "Supply at least one competitor distinct from the site";

export const gapInput = z
  .strictObject({
    ...gapDomains,
    ...market,
    minVolume: z.number().int().min(0).default(50),
    barrierTop: z.number().int().min(0).max(20).default(0),
  })
  .refine(hasCompetitor, competitorError);
export const serpInput = z.strictObject({
  keyword,
  ...projectScope,
  domain: domain.optional(),
  ...market,
});
export const backlinkRowCap = z.number().int().min(1).max(1000).default(200);

export const backlinksInput = z.strictObject({
  ...projectScope,
  domain: domain.optional(),
  competitors: competitors.optional(),
  maxRows: backlinkRowCap,
});
export const linkGapInput = z
  .strictObject({ ...gapDomains, maxRows: backlinkRowCap })
  .refine(hasCompetitor, competitorError);
export const ranksInput = z.strictObject({
  projectId: entityId.optional(),
  domain: domain.optional(),
  competitors: competitors.optional(),
  ...market,
  keywords: keywords.optional(),
});

export const searchConsoleInput = z.strictObject({
  ...projectScope,
  domain: domain.optional(),
  brand: z.enum(["non-brand", "branded"]).optional(),
  days: z.number().int().min(7).max(180).default(28),
  limit: z.number().int().min(1).max(500).default(50),
});
