import { z } from "zod";
import { starterPromptCount } from "./budget.js";
import { availableEngines } from "./engines-shared.js";
import {
  brandFields,
  defaultEngines,
  distinctFromBrand,
  engines,
  entityId,
  projectInput,
  prompt,
  siteFields,
  sourceFields,
  type AiSearchSettings,
  type Project,
} from "./inputs.js";

export const setupSteps = [
  "site",
  "brand-draft",
  "brand",
  "sources",
  "prompts",
  "keywords",
  "prompt-review",
  "check",
] as const;
const paidSteps = new Set<string>([
  "brand-draft",
  "prompts",
  "keywords",
  "check",
]);
const setupValues = z.strictObject({
  domain: z.string().max(500),
  location: siteFields.location,
  language: siteFields.language,
  brand: z.string().max(120),
  about: z.string().max(2000),
  aliases: z.string().max(10_000),
  competitors: z.string().max(10_000),
  facts: z.string().max(10_000),
  topics: z.string().max(10_000),
  gscSite: z.string().max(500),
  ga4Property: z.string().max(200),
  prompts: z.string().max(150_000),
  engines: z.string().max(200),
  dailyCreditLimit: z.number().int().min(1).max(100_000),
  checkRunId: z.string().max(200),
  warning: z.string().max(500),
});
export const setupState = z.strictObject({
  step: z.enum(setupSteps).nullable(),
  values: setupValues,
  pending: entityId.optional(),
});
export const setupUpdate = setupState.extend({
  revision: z.number().int().nonnegative(),
});
export type SetupState = z.output<typeof setupState>;
type SetupValues = SetupState["values"];

const confirmed = z.strictObject({
  confirmed: z.literal(true),
  attempt: entityId,
});
export const draftBrandInput = confirmed;
export const firstCheckInput = confirmed;
export const writePromptsInput = confirmed.extend({
  count: z.number().int().min(10).max(20).default(starterPromptCount),
});
export const keywordPromptsInput = projectInput
  .extend({
    confirmed: z.literal(true),
    attempt: entityId.optional(),
    seeds: z.array(z.string().trim().min(1).max(100)).max(8).default([]),
    minVolume: z.number().int().min(1).max(100_000).default(10),
    count: z.number().int().min(5).max(60).default(25),
    add: z.boolean().default(false),
  })
  .refine(
    ({ attempt, projectId, add }) =>
      !attempt || (projectId === "default" && !add),
    "Setup keyword research returns suggestions for the default project",
  );

export function initialSetup(
  settings: AiSearchSettings,
  project?: Project,
): SetupState {
  const config = project ?? settings;
  return {
    step: "site",
    values: {
      domain: config.domain === "example.com" ? "" : config.domain,
      location: config.location,
      language: config.language,
      brand: config.brand === "example.com" ? "" : config.brand,
      about: project?.about ?? "",
      aliases: JSON.stringify(project?.aliases ?? []),
      competitors: JSON.stringify(config.competitors),
      facts: JSON.stringify(project?.facts ?? []),
      topics: JSON.stringify(project?.topics ?? []),
      gscSite: project ? (project.gscSite ?? "") : "auto",
      ga4Property: project ? (project.ga4Property ?? "") : "auto",
      prompts: "[]",
      engines: JSON.stringify(project?.engines ?? defaultEngines),
      dailyCreditLimit: project?.dailyCreditLimit ?? 200,
      checkRunId: "",
      warning: "",
    },
  };
}

const siteSchema = z.object(siteFields);
const brandSchema = z
  .object(brandFields)
  .refine(
    ({ competitors }) => competitors.length >= 2,
    "Add at least two competitors",
  );

function decodeList<T>(schema: z.ZodType<T>, value: string, label: string) {
  try {
    return schema.parse(JSON.parse(value));
  } catch {
    throw new Error(`Enter a valid ${label} list`);
  }
}

export function setupProject(values: SetupValues) {
  const site = siteSchema.parse(values);
  const brand = brandSchema.parse({
    ...values,
    aliases: decodeList(brandFields.aliases, values.aliases, "alias"),
    competitors: decodeList(
      brandFields.competitors,
      values.competitors,
      "competitor",
    ),
    facts: decodeList(brandFields.facts, values.facts, "fact"),
    topics: decodeList(brandFields.topics, values.topics, "topic"),
  });
  if (!distinctFromBrand({ ...site, ...brand }))
    throw new Error("Competitors must be distinct from the brand");
  return {
    ...site,
    ...brand,
    ...z.object(sourceFields).parse({
      gscSite: values.gscSite.trim() || null,
      ga4Property: values.ga4Property.trim() || null,
    }),
    engines: decodeList(engines, values.engines, "engine"),
    dailyCreditLimit: values.dailyCreditLimit,
  };
}

export function setupPrompts(values: SetupValues) {
  const prompts = decodeList(
    z.array(prompt).min(1).max(300),
    values.prompts,
    "prompt",
  );
  if (!prompts.some(({ active }) => active))
    throw new Error("Add at least one active prompt");
  return prompts;
}

export function setupTransition(current: SetupState, next: SetupState) {
  if (current.step === null) throw new Error("Setup is complete");
  const from = current.step;
  const advancing = next.step !== from;
  if (
    advancing &&
    next.step !== (setupSteps[setupSteps.indexOf(from) + 1] ?? null)
  )
    throw new Error("Complete the current setup step first");
  if (next.pending && (advancing || current.pending || !paidSteps.has(from)))
    throw new Error("The current step cannot start this Run");
  if (!advancing && !next.pending && !current.pending) return next;
  const values = {
    ...next.values,
    ...siteSchema.parse(next.values),
    checkRunId: current.values.checkRunId,
  };
  if (
    setupSteps.indexOf(from) >= setupSteps.indexOf("brand") &&
    (advancing || next.pending)
  )
    setupProject(values);
  if (next.step === "check" || next.step === null) {
    setupPrompts(values);
    if (!availableEngines(setupProject(values).engines).length)
      throw new Error("Choose at least one available engine");
  }
  return { ...next, values };
}
