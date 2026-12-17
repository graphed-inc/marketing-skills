import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { weeklyCheck } from "../workflows/check.js";

export default action(
  {
    input: z.strictObject({}),
    confirm: true,
    concurrency: { key: "ai-search-check", limit: 1 },
    schedule: { cron: "0 7 * * 1", tz: "UTC", input: {} },
  },
  weeklyCheck,
);
