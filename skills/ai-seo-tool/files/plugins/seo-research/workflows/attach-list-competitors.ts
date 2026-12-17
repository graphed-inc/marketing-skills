import type { z } from "zod";
import type { listCompetitorsInput } from "../lists.js";
import { attachListCompetitors } from "./lists-storage.js";

export async function attachListCompetitorsWorkflow(
  input: z.output<typeof listCompetitorsInput>,
) {
  "use workflow";
  return attachListCompetitors(input);
}
