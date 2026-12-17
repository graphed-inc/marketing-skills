import { action } from "@graphed/cloud-sdk";
import { concurrency, updateRow } from "../inputs.js";
import { updateRowWorkflow } from "../workflows/runs.js";

export default action({ input: updateRow, concurrency }, updateRowWorkflow);
