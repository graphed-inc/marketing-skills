import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { cellInput, mutationConcurrency } from "../inputs.js";
import { runConcepts } from "../workflows/research.js";

export default action(
  {
    input: cellInput.extend({ confirmed: z.literal(true) }),
    confirm: true,
    concurrency: mutationConcurrency,
  },
  runConcepts,
);
