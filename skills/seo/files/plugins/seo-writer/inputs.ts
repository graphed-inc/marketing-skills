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
const selection = { keywords: z.array(keyword).min(1).max(100) };
export const sourceSelection = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("manual"), ...selection }),
  z.strictObject({ source: z.literal("list"), listId: id, ...selection }),
  z.strictObject({ source: z.literal("shortlist"), ...selection }),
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
