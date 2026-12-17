import { action } from "@graphed/cloud-sdk";
import { concurrency, empty } from "../inputs.js";
import { scheduledWorkflow } from "../workflows/scheduled.js";

export default action(
  {
    input: empty,
    concurrency,
    confirm: true,
    schedule: { cron: "0 8 * * *", tz: "UTC", input: {} },
  },
  scheduledWorkflow,
);
