import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { paidItem } from "../inputs.js";
import { runBrief } from "../workflows/writer.js";

export default action(
  {
    input: paidItem.safeExtend({
      /** Plan an update of the page Search Console shows for this keyword. */
      refresh: z.boolean().optional(),
    }),
    confirm: true,
  },
  runBrief,
);
