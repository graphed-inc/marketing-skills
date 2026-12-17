import type { z } from "zod";
import type { pausePromptInput } from "../inputs.js";
import { pausePromptRecord } from "./project-actions.js";

export async function pausePrompt(input: z.output<typeof pausePromptInput>) {
  "use workflow";
  return pausePromptRecord(input);
}
