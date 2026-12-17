import { action } from "@graphed/cloud-sdk";
import { concurrency, empty } from "../inputs.js";
import { runDailyReview } from "../workflows/review.js";
export default action(
  {
    input: empty,
    concurrency,
    schedule: { cron: "0 8 * * *", tz: "America/New_York", input: {} },
  },
  runDailyReview,
);
