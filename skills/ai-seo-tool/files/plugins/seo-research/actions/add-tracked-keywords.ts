import { action } from "@graphed/cloud-sdk";
import { trackKeywordsInput } from "../inputs.js";
import { addTrackedKeywordsWorkflow } from "../workflows/add-tracked-keywords.js";

export default action(
  { input: trackKeywordsInput, confirm: true },
  addTrackedKeywordsWorkflow,
);
