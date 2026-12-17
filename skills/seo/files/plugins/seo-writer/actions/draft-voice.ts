import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { id, projectInput } from "../inputs.js";
import { runVoice } from "../workflows/writer.js";

export default action(
  {
    input: projectInput
      .extend({ attempt: id.optional(), confirmed: z.literal(true) })
      .refine(
        ({ attempt, projectId }) => !attempt || projectId !== undefined,
        "Select the setup project",
      ),
    confirm: true,
  },
  runVoice,
);
