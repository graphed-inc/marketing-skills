import type { ActionContext, QueryContext } from "@graphed/cloud-sdk";
import { z } from "zod";
import { classifications } from "./domain-shared.js";
import type { Settings } from "./settings-shared.js";

export type ReadContext = QueryContext & { settings: Settings };
export type WriteContext = ActionContext & { settings: Settings };
export const empty = z.strictObject({});
export const confirmation = z.object({
  confirmed: z.literal(true),
  attempt: z.uuid(),
});
export const reviewInput = confirmation.extend({
  ai: z.boolean().default(false),
});
export const researchInput = confirmation.extend({
  target: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
});
export const decision = z.object({ id: z.string().min(1).max(200) });
export const searchInput = z.object({
  page: z.number().int().min(0).max(1000).default(0),
  search: z.string().trim().max(120).default(""),
  campaign: z.enum(["testing", "winners", "brand", "other"]).optional(),
  classification: z.enum(classifications).optional(),
});
export const concurrency = {
  key: "google-ads:review",
  limit: 1,
  onFull: "queue",
} as const;
