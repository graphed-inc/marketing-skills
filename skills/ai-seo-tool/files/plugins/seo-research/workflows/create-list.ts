import type { z } from "zod";
import type { createListInput } from "../lists.js";
import { createList } from "./lists-storage.js";

export async function createListWorkflow(
  input: z.output<typeof createListInput>,
) {
  "use workflow";
  return createList(input);
}
