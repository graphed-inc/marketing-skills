import { z } from "zod";
import {
  cms,
  connection,
  id,
  sourceSelection,
  voice,
  type WriterSettings,
} from "./inputs.js";

export const steps = [
  "project",
  "voice",
  "cms",
  "keywords",
  "brief",
  "draft",
] as const;
export const setupState = z.strictObject({
  step: z.enum(steps).nullable(),
  pending: id.optional(),
  values: z.strictObject({
    projectId: id,
    brandVoice: voice.shape.brandVoice,
    audience: voice.shape.audience,
    cta: voice.shape.cta,
    avoid: voice.shape.avoid,
    sitemapUrl: z.union([voice.shape.sitemapUrl.unwrap(), z.literal("")]),
    cms,
    cmsConnection: z.union([connection, z.literal("")]),
    selection: z.string().max(8000),
    itemId: z.string().max(200),
    briefId: z.string().max(200),
    draftId: z.string().max(200),
    warning: z.string().max(500),
    voiceReviewed: z.boolean().default(false),
  }),
});
export const setupUpdate = setupState.extend({
  revision: z.number().int().nonnegative(),
});
export type SetupState = z.output<typeof setupState>;
export type PaidSetupStep = "voice" | "brief" | "draft";

export function initialSetup(settings: WriterSettings): SetupState {
  return {
    step: "project",
    values: {
      projectId: settings.projectId,
      ...settings.voice,
      sitemapUrl: settings.voice.sitemapUrl ?? "",
      cms: settings.cms,
      cmsConnection: settings.cmsConnection ?? "",
      selection: "",
      itemId: "",
      briefId: "",
      draftId: "",
      warning: "",
      voiceReviewed: false,
    },
  };
}

export function setupTransition(
  current: SetupState,
  requested: SetupState,
): SetupState {
  if (current.step === null) throw new Error("Setup is complete");
  const advancing = requested.step !== current.step;
  if (
    advancing &&
    requested.step !== (steps[steps.indexOf(current.step) + 1] ?? null)
  )
    throw new Error("Complete the current setup step first");
  if (
    requested.pending &&
    (advancing ||
      (current.pending && requested.pending !== current.pending) ||
      !["voice", "brief", "draft"].includes(current.step))
  )
    throw new Error("The current step cannot start this Run");

  if (current.pending && requested.pending === current.pending) return current;

  const values = { ...current.values };
  if (current.step === "project") values.projectId = requested.values.projectId;
  if (current.step === "voice") {
    const { brandVoice, audience, cta, avoid, sitemapUrl, voiceReviewed } =
      requested.values;
    Object.assign(values, {
      brandVoice,
      audience,
      cta,
      avoid,
      sitemapUrl,
      voiceReviewed,
    });
  }
  if (current.step === "cms") {
    values.cms =
      requested.values.cms === "ghost" ? "none" : requested.values.cms;
    values.cmsConnection =
      values.cms === "none" ? "" : requested.values.cmsConnection;
    if (advancing && values.cms !== "none" && !values.cmsConnection)
      throw new Error("Enter the CMS connection name");
  }
  if (current.step === "keywords") {
    if (advancing) setupSelection(requested.values.selection);
    values.selection = requested.values.selection;
  }
  if (advancing && current.step === "brief" && !values.briefId)
    throw new Error("Generate the first brief before continuing");
  if (advancing && current.step === "draft" && !values.draftId)
    throw new Error("Generate the first draft before continuing");
  return { step: requested.step, values, pending: requested.pending };
}

export function setupSelection(value: string) {
  const parsed = sourceSelection.safeParse(JSON.parse(value || "null"));
  if (
    !parsed.success ||
    parsed.data.keywords.length > (parsed.data.source === "manual" ? 1 : 5)
  )
    throw new Error(
      "Enter a keyword or pick up to five from a list or shortlist",
    );
  return parsed.data;
}

export function setupVoice(values: SetupState["values"]) {
  return voice.parse({ ...values, sitemapUrl: values.sitemapUrl || undefined });
}
