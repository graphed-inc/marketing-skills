import type { z } from "zod";
import type { searchConsoleInput } from "../inputs.js";
import { importTrackedKeywords } from "./projects.js";

export async function importTrackedKeywordsWorkflow(
  input: z.output<typeof searchConsoleInput>,
) {
  "use workflow";
  return importTrackedKeywords(input);
}
