import type { z } from "zod";
import type { updateProjectInput } from "../inputs.js";
import { updateProjectRecord } from "./project-actions.js";

export async function updateProject(
  input: z.output<typeof updateProjectInput>,
) {
  "use workflow";
  return updateProjectRecord(input);
}
