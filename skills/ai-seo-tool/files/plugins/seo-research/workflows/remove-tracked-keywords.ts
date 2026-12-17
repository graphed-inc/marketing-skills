import type { z } from "zod";
import type { trackKeywordsInput } from "../inputs.js";
import { removeTrackedKeywords } from "./projects.js";

export async function removeTrackedKeywordsWorkflow(
  input: z.output<typeof trackKeywordsInput>,
) {
  "use workflow";
  return removeTrackedKeywords(input);
}
