import { z } from "zod";

export const setupStep = z.enum(["source", "columns", "run", "done"]);
export type SetupStep = z.output<typeof setupStep>;
export function nextSetupStep(step: string): SetupStep {
  switch (setupStep.parse(step)) {
    case "source":
      return "columns";
    case "columns":
      return "run";
    case "run":
    case "done":
      return "done";
  }
}
