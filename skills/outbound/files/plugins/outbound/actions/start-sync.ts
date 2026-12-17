import { action } from "@graphed/cloud-sdk";
import { concurrency, empty } from "../inputs.js";
import { syncWorkflow } from "../workflows/sync.js";

export default action({ input: empty, concurrency }, syncWorkflow);
