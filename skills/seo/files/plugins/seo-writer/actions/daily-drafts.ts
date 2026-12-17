import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { runDaily } from "../workflows/writer.js";

export default action(
  {
    input: z.strictObject({}),
    schedule: { cron: "0 8 * * *", tz: "UTC", input: {} },
    confirm: true,
  },
  runDaily,
);
