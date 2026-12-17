import { action } from "@graphed/cloud-sdk";
import { concurrency, leadSearch } from "../inputs.js";
import { leadWorkflow } from "../workflows/runs.js";

export default action(
  { input: leadSearch, concurrency, confirm: true },
  leadWorkflow,
);
