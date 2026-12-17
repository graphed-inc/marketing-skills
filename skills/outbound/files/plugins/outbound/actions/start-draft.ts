import { action } from "@graphed/cloud-sdk";
import { concurrency, oneDraft } from "../inputs.js";
import { draftWorkflow } from "../workflows/draft.js";

export default action(
  { input: oneDraft, concurrency, confirm: true },
  draftWorkflow,
);
