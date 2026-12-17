import type { z } from "zod";
import type { listKeywordsInput } from "../lists.js";
import { addListKeywords } from "./lists-storage.js";

export async function addListKeywordsWorkflow(
  input: z.output<typeof listKeywordsInput>,
) {
  "use workflow";
  return addListKeywords(input);
}
