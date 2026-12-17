import type { z } from "zod";
import type { removePromptsInput } from "../inputs.js";
import { removePromptRecords } from "./project-actions.js";

export async function removePrompts(
  input: z.output<typeof removePromptsInput>,
) {
  "use workflow";
  return removePromptRecords(input);
}
