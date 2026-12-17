import type { z } from "zod";
import type { listInput } from "../lists.js";
import { deleteList } from "./lists-storage.js";

export async function deleteListWorkflow(input: z.output<typeof listInput>) {
  "use workflow";
  return deleteList(input);
}
