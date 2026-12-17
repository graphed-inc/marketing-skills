import type { z } from "zod";
import type { createProjectInput } from "../inputs.js";
import { createProjectRecord } from "./project-actions.js";

export async function createProject(
  input: z.output<typeof createProjectInput>,
) {
  "use workflow";
  return createProjectRecord(input);
}
