import { action } from "@graphed/cloud-sdk";
import { ranksInput } from "../inputs.js";
import { checkRanks } from "../workflows/check-ranks.js";

export default action(
  {
    input: ranksInput,
    confirm: true,
    schedule: { cron: "0 6 * * *", tz: "UTC", input: {} },
  },
  checkRanks,
);
