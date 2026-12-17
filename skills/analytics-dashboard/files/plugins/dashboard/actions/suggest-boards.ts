import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { id } from "../inputs.js";
import { suggestBoards } from "../workflows/suggest.js";

export default action(
  {
    input: z.object({
      confirmed: z.literal(true),
      attempt: id,
      fingerprint: z.string().length(64),
    }),
    confirm: true,
  },
  suggestBoards,
);
