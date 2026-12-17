import { z } from "zod";
import { boardInput, id, identifier, range, title } from "./inputs.js";

export const setupSteps = [
  "source",
  "table",
  "measure",
  "preview",
  "suggest",
] as const;
const step = z.enum(setupSteps).nullable();
export const setupValues = z.object({
  schema: identifier.optional(),
  table: identifier.optional(),
  title: title.optional(),
  dateColumn: identifier.optional(),
  metric: z.string().max(255).optional(),
  groupBy: z.string().max(255).optional(),
  defaultRange: range.optional(),
  suggestions: z.string().max(16_384).optional(),
  suggestionWarning: z.string().max(500).optional(),
  fingerprint: z.string().max(128).optional(),
  boardId: id.optional(),
  saveKey: id.optional(),
});
export const setupState = z.object({
  step,
  values: setupValues,
  pending: id.optional(),
});
export const setupResult = setupState.extend({
  suggestionsEnabled: z.boolean(),
});
export const setupUpdate = setupState.extend({
  confirmed: z.literal(true).optional(),
});

export type Setup = z.output<typeof setupState>;
export type Draft = z.output<typeof setupValues>;

export function initialSetup(defaultRange = 90): Setup {
  return { step: "source", values: { defaultRange } };
}

export function draftBoard(values: Draft) {
  return boardInput.safeParse({
    schema: values.schema,
    table: values.table,
    title: values.title,
    dateColumn: values.dateColumn,
    measure: values.metric
      ? { kind: "sum", column: values.metric }
      : { kind: "count" },
    groupBy: values.groupBy || undefined,
    defaultRange: values.defaultRange,
  });
}

export function setupTransition(
  current: Setup,
  proposed: z.output<typeof setupUpdate>,
  suggestions = true,
): Setup {
  const { step, values, pending, confirmed } = proposed;
  const currentIndex =
    current.step === null
      ? setupSteps.length
      : setupSteps.indexOf(current.step);
  const nextIndex =
    step === null ? setupSteps.length : setupSteps.indexOf(step);
  const skipDisabled =
    !suggestions && current.step === "preview" && step === null;
  const reset =
    (current.step === null && step === "source") ||
    (!suggestions && current.step === "suggest" && step === null);
  if (Math.abs(nextIndex - currentIndex) > 1 && !skipDisabled && !reset)
    throw new Error("Finish the current setup step first.");
  if (step === "suggest" && !suggestions)
    throw new Error("Board suggestions are disabled.");
  if (
    pending &&
    (step !== "suggest" ||
      current.step !== step ||
      !confirmed ||
      !values.fingerprint)
  )
    throw new Error("Confirm the AI estimate before running suggestions.");
  if (nextIndex >= 1) identifier.parse(values.schema);
  if (nextIndex >= 2) identifier.parse(values.table);
  if (nextIndex >= 3 && !draftBoard(values).success)
    throw new Error("Choose a date column, measure and title.");
  return { step, values, pending };
}
