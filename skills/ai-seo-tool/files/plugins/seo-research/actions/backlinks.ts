import { action } from "@graphed/cloud-sdk";
import { backlinksInput } from "../inputs.js";
import { backlinksOverview } from "../workflows/backlinks.js";

export default action(
  { input: backlinksInput, confirm: true },
  backlinksOverview,
);
