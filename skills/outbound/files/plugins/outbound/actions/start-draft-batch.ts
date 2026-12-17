import { action } from "@graphed/cloud-sdk";
import { concurrency, batchDraft } from "../inputs.js";
import { batchWorkflow } from "../workflows/draft.js";

export default action(
  { input: batchDraft, concurrency, confirm: true },
  batchWorkflow,
);
