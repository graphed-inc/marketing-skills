import { z } from "zod";
import { campaignIds, id, warehouseSchema } from "./settings-shared.js";

export const steps = [
  "account",
  "campaigns",
  "warehouse",
  "keywords",
  "review",
  "done",
] as const;
export type SetupStep = (typeof steps)[number];
export const account = z.object({
  customerId: id,
  loginCustomerId: id,
  productContext: z.string().trim().max(2000).default(""),
});
export const setupUpdate = z.discriminatedUnion("step", [
  account.extend({ step: z.literal("account") }),
  z.object({ step: z.literal("campaigns"), campaigns: campaignIds }),
  z.object({ step: z.literal("warehouse"), warehouseSchema }),
  z.object({ step: z.literal("keywords") }),
  z.object({ step: z.literal("review"), reviewId: z.string().min(1).max(200) }),
]);

export function transition(
  current: SetupStep,
  submitted: Exclude<SetupStep, "done">,
): SetupStep {
  const next = steps[steps.indexOf(submitted) + 1];
  if (!next || current !== submitted)
    throw new Error("Complete setup in order.");
  return next;
}
