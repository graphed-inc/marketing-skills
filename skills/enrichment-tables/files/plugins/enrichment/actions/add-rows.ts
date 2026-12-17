import { action } from "@graphed/cloud-sdk";
import { concurrency, addRows } from "../inputs.js";
import { addRowsWorkflow } from "../workflows/runs.js";

export default action({ input: addRows, concurrency }, addRowsWorkflow);
