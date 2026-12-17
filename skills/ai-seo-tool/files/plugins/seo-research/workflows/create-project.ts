import type { z } from "zod";
import type { createProjectInput } from "../inputs.js";
import { createProject } from "./projects.js";

export async function createProjectWorkflow(
  input: z.output<typeof createProjectInput>,
) {
  "use workflow";
  return createProject(input);
}
