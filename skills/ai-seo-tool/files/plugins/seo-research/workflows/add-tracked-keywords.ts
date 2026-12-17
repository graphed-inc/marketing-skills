import type { z } from "zod";
import type { trackKeywordsInput } from "../inputs.js";
import { addTrackedKeywords } from "./projects.js";

export async function addTrackedKeywordsWorkflow(
  input: z.output<typeof trackKeywordsInput>,
) {
  "use workflow";
  return addTrackedKeywords(input);
}
