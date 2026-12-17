import type { z } from "zod";
import type { projectInput } from "../inputs.js";
import { deleteProject } from "./projects.js";

export async function deleteProjectWorkflow(
  input: z.output<typeof projectInput>,
) {
  "use workflow";
  return deleteProject(input);
}
