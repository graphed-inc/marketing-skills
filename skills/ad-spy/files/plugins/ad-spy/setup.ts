import { z } from "zod";
import {
  attemptKey,
  brand,
  competitorList,
  domain,
  draftSettings,
  readySettings,
  type Settings,
} from "./inputs.js";

export const setupSteps = [
  "brand",
  "competitors",
  "platforms",
  "pull",
  "research",
  "done",
] as const;
const step = z.enum(setupSteps);
export type SetupStep = z.output<typeof step>;
export type AttemptStep = Exclude<SetupStep, "platforms" | "done">;

export const setupState = z.strictObject({
  step,
  values: z.strictObject({
    ...draftSettings.shape,
    reviewStage: z
      .enum(["brand-review", "resolve", "account-review"])
      .nullable()
      .default(null),
    lookupJson: z.string().max(48_000).default(""),
    category: z.string().trim().max(120).default(""),
    exa: z.boolean().default(false),
    rebuildNeeds: z.boolean().default(false),
    pullRunId: z.string().max(300).nullable().default(null),
    researchRunId: z.string().max(300).nullable().default(null),
  }),
  pending: attemptKey.optional(),
});
export const setupUpdate = setupState.extend({
  revision: z.number().int().nonnegative(),
});
export type SetupState = z.output<typeof setupState>;

export function initialSetup(config: Settings): SetupState {
  return {
    step: "brand",
    values: {
      ...config,
      reviewStage: null,
      lookupJson: "",
      category: "",
      exa: false,
      rebuildNeeds: false,
      pullRunId: null,
      researchRunId: null,
    },
  };
}

export function setupSettings(values: SetupState["values"]): Settings {
  const {
    brand,
    competitors,
    platforms,
    adsPerPull,
    maxMetaPages,
    transcripts,
    dailyPull,
    dailyCreditLimit,
  } = values;
  return draftSettings.parse({
    brand,
    competitors,
    platforms,
    adsPerPull,
    maxMetaPages,
    transcripts,
    dailyPull,
    dailyCreditLimit,
  });
}

export function setupTransition(
  current: SetupState,
  next: SetupState,
): SetupState {
  const index = setupSteps.indexOf(current.step);
  const advancing = next.step !== current.step;
  if (current.step === "done") throw new Error("Setup is complete");
  if (advancing && next.step !== setupSteps[index + 1])
    throw new Error("Complete the current setup step first");
  if (
    next.pending &&
    (advancing || current.pending || current.step === "platforms")
  )
    throw new Error("Release the current attempt before starting another Run");
  const values = {
    ...next.values,
    ...setupSettings(next.values),
    pullRunId: current.values.pullRunId,
    researchRunId: current.values.researchRunId,
  };
  if ((advancing || next.pending) && current.step === "brand")
    values.brand = advancing
      ? brand.parse(values.brand)
      : { ...values.brand, domain: domain.parse(values.brand.domain) };
  if ((advancing || next.pending) && current.step === "competitors")
    competitorList.parse(values.competitors);
  if (current.step === "pull" || ((advancing || next.pending) && index >= 2))
    readySettings(setupSettings(values));
  if (
    index >= 3 &&
    JSON.stringify(setupSettings(current.values)) !==
      JSON.stringify(setupSettings(values)) &&
    (current.step !== "pull" || next.step !== "pull" ||
      JSON.stringify(current.values.brand) !== JSON.stringify(values.brand))
  )
    throw new Error(
      "Use settings to edit the workspace after configuring platforms",
    );
  return { step: next.step, values, pending: next.pending };
}
