import { action } from "@graphed/cloud-sdk";
import { concurrency, startRun } from "../inputs.js";
import { columnWorkflow } from "../workflows/runs.js";

export default action(
  { input: startRun, concurrency, confirm: true },
  columnWorkflow,
);
