import { action } from "@graphed/cloud-sdk";
import { empty, mutationConcurrency } from "../inputs.js";
import { runDailyPull } from "../workflows/pull.js";

export default action(
  {
    input: empty,
    confirm: true,
    concurrency: mutationConcurrency,
    schedule: { cron: "0 8 * * *", tz: "UTC", input: {} },
  },
  runDailyPull,
);
