import type { PluginContext } from "@graphed/cloud-sdk";
import { z } from "zod";

export const id = z.string().trim().min(1).max(200);
export const keyword = z.string().trim().min(1).max(200);
export const cms = z.enum(["none", "ghost", "wordpress"]);
export const connection = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9-]{0,62}$/);
export const voice = z.object({
  brandVoice: z
    .string()
    .trim()
    .max(2000)
    .default("Clear, practical and specific."),
  audience: z.string().trim().max(2000).default(""),
  cta: z.string().trim().max(1000).default(""),
  avoid: z
    .string()
    .trim()
    .max(2000)
    .default("Unsupported claims and invented examples."),
  sitemapUrl: z.url({ protocol: /^https?$/ }).optional(),
});
export const dailyDraftLimit = z.number().int().min(0).max(100);

export const settings = z.strictObject({
  projectId: id.default("default"),
  cms: cms.default("none"),
  cmsConnection: connection.optional(),
  dailyDrafts: dailyDraftLimit.default(0),
  dailyCreditLimit: z.number().int().min(1).max(100_000).default(100),
  voice: voice.default(() => voice.parse({})),
});
export type WriterSettings = z.output<typeof settings>;
export type Voice = z.output<typeof voice>;
export type WriterContext = PluginContext<typeof settings>;

export const projectInput = z.strictObject({ projectId: id.optional() });
export const itemInput = projectInput.extend({ itemId: id });
export const pageInput = {
  limit: z.number().int().min(1).max(500).default(50),
  offset: z.number().int().min(0).max(100_000).default(0),
};
export const priority = z.number().int().min(1).max(1000).default(100);
/** The Search Console days a keyword was picked from. */
export const searchPeriod = z.strictObject({
  days: z.number().int().min(7).max(180),
  through: z.iso.date(),
});
export type SearchPeriod = z.output<typeof searchPeriod>;
/** The first and last day of a period. Both days count. */
export function periodDates({ days, through }: SearchPeriod) {
  const from = new Date(`${through}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - days + 1);
  return { from: from.toISOString().slice(0, 10), through };
}
/** What Search Console recorded for a keyword, saved with its queue item. */
export const searchEvidence = z.object({
  site: z.string(),
  from: z.string(),
  through: z.string(),
  position: z.number().nullable(),
  impressions: z.number(),
  clicks: z.number(),
  /** The site's page that earns the most clicks for the keyword. */
  page: z.string().nullable(),
});
export type SearchEvidence = z.output<typeof searchEvidence>;
const selection = { keywords: z.array(keyword).min(1).max(100) };
export const sourceSelection = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("manual"),
    searchConsole: searchPeriod.optional(),
    ...selection,
  }),
  z.strictObject({ source: z.literal("list"), listId: id, ...selection }),
  /** Without a runId, the project's latest keyword-gap report. */
  z.strictObject({
    source: z.literal("shortlist"),
    runId: id.optional(),
    ...selection,
  }),
]);
export const paidItem = itemInput
  .extend({
    attempt: id.optional(),
    confirmed: z.literal(true).optional(),
  })
  .refine(
    ({ attempt, confirmed }) => !attempt || confirmed === true,
    "Confirm the setup run",
  );
export const itemStatus = z.enum([
  "queued",
  "briefed",
  "drafted",
  "pushed",
  "failed",
]);
