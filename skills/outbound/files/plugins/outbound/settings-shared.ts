import type { LlmModel } from "@graphed/cloud-sdk";
import { z } from "zod";
import { REPLY_MODES } from "./playbook-shared.js";

export const models = [
  "openai/gpt-4o-mini",
  "openai/gpt-4o",
  "google/gemini-2.5-flash-lite",
  "anthropic/claude-haiku-4.5",
  "anthropic/claude-sonnet-4.5",
] as const satisfies readonly LlmModel[];
export const externalServiceName = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9-]{0,62}$/);
export const sendCap = z.number().int().min(1).max(100);
export const vendorId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/);
export const settings = z.strictObject({
  externalService: externalServiceName.default("instantly"),
  defaultReplyMode: z.literal("draft").default("draft"),
  campaignIds: z.array(vendorId).max(25).default([]),
  dailySendCap: sendCap.default(10),
  sync: z.boolean().default(false),
  dailyCreditLimit: z.number().min(0).max(1000).default(10),
  model: z.enum(models).default("openai/gpt-4o-mini"),
});
export type Settings = z.output<typeof settings>;
export const AUTO_SEND_CONFIRMATION = "EMAIL REAL PEOPLE";
export const modeUpdate = z
  .strictObject({
    campaignId: vendorId,
    mode: z.enum(REPLY_MODES),
    dailySendCap: sendCap.optional(),
    confirmation: z.literal(AUTO_SEND_CONFIRMATION).optional(),
  })
  .refine(
    ({ mode, confirmation }) =>
      mode !== "auto-send" || confirmation === AUTO_SEND_CONFIRMATION,
    {
      message: "Type EMAIL REAL PEOPLE to enable auto-send.",
      path: ["confirmation"],
    },
  );

export const setupSteps = [
  "connect",
  "campaigns",
  "playbook",
  "test",
  "done",
] as const;
export type SetupStep = (typeof setupSteps)[number];
export const savedSetup = z.object({
  step: z.enum(setupSteps),
  config: settings,
});
export const setupUpdate = z.discriminatedUnion("step", [
  z.strictObject({
    step: z.literal("connect"),
    externalService: externalServiceName,
  }),
  z.strictObject({
    step: z.literal("campaigns"),
    campaignIds: z.array(vendorId).min(1).max(25),
  }),
  z.strictObject({
    step: z.literal("playbook"),
    campaignId: vendorId,
    markdown: z.string().trim().min(40).max(12_000),
    attempt: z.uuid(),
  }),
  z.strictObject({ step: z.literal("test"), attempt: z.uuid() }),
]);
export function setupTransition(
  current: SetupStep,
  completed: Exclude<SetupStep, "done">,
): SetupStep {
  const next = setupSteps[setupSteps.indexOf(current) + 1];
  if (current !== completed || next === undefined)
    throw new Error("Complete the current setup step first.");
  return next;
}
