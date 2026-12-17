import { action } from "@graphed/cloud-sdk";
import { concurrency, importCsv } from "../inputs.js";
import { importWorkflow } from "../workflows/runs.js";

export default action({ input: importCsv, concurrency }, importWorkflow);
