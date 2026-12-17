import { z } from "zod";
import { assertNameList, keepNameShaped } from "./name-list-shared.js";

export const platformExplanation =
  "Applying changes to Google Ads needs a platform update. Approve proposals here and apply them in Google Ads for now.";
export const id = z
  .string()
  .trim()
  .regex(/^(?:\d+(?:-\d+)*|)$/)
  .transform((value) => value.replaceAll("-", ""));
export const warehouseSchema = z
  .string()
  .trim()
  .regex(/^google_ads_[a-zA-Z0-9_]+$/);
export const roles = ["testing", "winners", "brand"] as const;
export const campaignIds = z
  .object({ testing: id, winners: id, brand: id })
  .refine(({ testing, winners, brand }) => {
    const configured = [testing, winners, brand].filter(Boolean);
    return new Set(configured).size === configured.length;
  }, "Campaign IDs must be distinct");
const names = z.array(z.string().max(100)).max(100);
export const settings = z.strictObject({
  customerId: id.default(""),
  loginCustomerId: id.default(""),
  campaigns: campaignIds.default({ testing: "", winners: "", brand: "" }),
  warehouseSchema: z.union([warehouseSchema, z.literal("")]).default(""),
  writes: z
    .object({ enabled: z.boolean().default(false) })
    .default({ enabled: false }),
  dailyReview: z.boolean().default(false),
  dailyCreditLimit: z.number().min(0).max(100000).default(20),
  brandTerms: names
    .transform((values) => keepNameShaped(values, "brand_terms").kept)
    .default([]),
  competitorNames: names
    .transform((values) => keepNameShaped(values, "competitor_names").kept)
    .default([]),
  blockedTerms: names
    .refine((values) => {
      try {
        assertNameList(values, "blocked_terms");
        return true;
      } catch {
        return false;
      }
    }, "Use names of up to four words for blocked terms")
    .default([]),
  productContext: z.string().trim().max(2000).default(""),
  caps: z
    .object({
      negatives: z.number().int().min(0).max(100).default(10),
      budgets: z.number().int().min(0).max(10).default(1),
      maxDailyShift: z.number().min(0).max(0.1).default(0.1),
      maxTotalBudget: z.number().min(0).default(600),
      writes: z.number().int().min(0).max(20).default(20),
      operations: z.number().int().min(0).max(200).default(200),
    })
    .prefault({}),
  creative: z
    .object({
      landingPage: z.url().refine((value) => /^https:\/\//i.test(value)),
      headlines: z.array(z.string().trim().min(1).max(30)).min(3).max(15),
      descriptions: z.array(z.string().trim().min(1).max(90)).length(2),
    })
    .optional(),
  thresholds: z
    .object({
      targetCpa: z.number().positive().default(150),
      minConversions: z.number().positive().default(1),
      wasteMinSpend: z.number().positive().default(25),
      lookbackDays: z.number().int().min(7).max(90).default(30),
      winnersTargetCpa: z.number().positive().default(500),
      demoteMinSpend: z.number().positive().default(300),
      demoteCpaMultiple: z.number().min(1).default(2),
      minConfidence: z.number().min(0.6).max(1).default(0.6),
    })
    .prefault({}),
});
export type Settings = z.output<typeof settings>;
export type CampaignRole = (typeof roles)[number];
export function campaignRole(config: Settings, campaignId: string) {
  return (
    roles.find((role) => campaignId && config.campaigns[role] === campaignId) ??
    "other"
  );
}
