import type { z } from "zod";
import type { addPromptsInput } from "../inputs.js";
import { addPromptRecords } from "./project-actions.js";

export async function addPrompts(input: z.output<typeof addPromptsInput>) {
  "use workflow";
  return addPromptRecords(input);
}
