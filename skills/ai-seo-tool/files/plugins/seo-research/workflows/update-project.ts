import type { z } from "zod";
import type { updateProjectInput } from "../inputs.js";
import { updateProject } from "./projects.js";

export async function updateProjectWorkflow(
  input: z.output<typeof updateProjectInput>,
) {
  "use workflow";
  return updateProject(input);
}
