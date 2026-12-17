import type { z } from "zod";
import type { removeListKeywordsInput } from "../lists.js";
import { removeListKeywords } from "./lists-storage.js";

export async function removeListKeywordsWorkflow(
  input: z.output<typeof removeListKeywordsInput>,
) {
  "use workflow";
  return removeListKeywords(input);
}
