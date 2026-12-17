import { z } from "zod";
import { briefSchema } from "../../brief-shared.js";
import { setupUpdate } from "../../setup.js";

export const workEstimate = z.object({
  credits: z.number(),
  toolCredits: z.number(),
  aiCredits: z.number(),
  maxCredits: z.number(),
  aiEstimated: z.literal(true),
  llmCalls: z.number(),
});

export const estimateResult = z.object({
  brief: workEstimate,
  draft: workEstimate,
  push: workEstimate,
  voice: workEstimate,
  dailyCreditLimit: z.number(),
  spentToday: z.number(),
  remainingToday: z.number(),
});

export const setupResult = setupUpdate.extend({
  runId: z.string().nullable(),
  runFailure: z.string().nullable(),
  externalRunInProgress: z.boolean(),
  summary: z
    .object({
      title: z.string(),
      wordCount: z.number(),
      internalLinks: z.number(),
      outline: briefSchema.shape.outline,
    })
    .nullable(),
});

export const swSections = [
  {
    id: "queue",
    label: "Queue",
    description: "Prioritize keywords and move them from brief to CMS draft.",
  },
  {
    id: "brief",
    label: "Brief",
    description:
      "Review the search intent, article outline and link recommendations.",
  },
  {
    id: "draft",
    label: "Draft",
    description: "Review article copy and compare saved versions.",
  },
  {
    id: "pages",
    label: "Pages",
    description: "Browse the pages available for internal linking.",
  },
  {
    id: "usage",
    label: "Usage",
    description: "Review tool calls and credits for the last 30 days.",
  },
  {
    id: "settings",
    label: "Settings",
    description: "Manage the writer profile, CMS and daily drafting schedule.",
  },
] as const;

export type SwSection = (typeof swSections)[number];
export const articlePath = (section: SwSection["id"]) =>
  section === "queue" ? "/articles" : `/articles/${section}`;

export function articleLink(
  section: SwSection["id"],
  project: string,
  item?: string,
) {
  return {
    path: articlePath(section),
    query: { ...(item ? { item } : {}), project },
  };
}

export function webUrl(input: string) {
  const url = URL.parse(input);
  return url &&
    ["https:", "http:"].includes(url.protocol) &&
    !url.username &&
    !url.password
    ? url.href
    : undefined;
}

export function scheduleCosts(drafts: number, perDraft: number) {
  const day = Math.round(drafts * perDraft * 100) / 100;
  return { day, month: Math.round(day * 30 * 100) / 100 };
}

export { formatCreditEstimate as formatEstimate } from "../../ai-cost.js";
