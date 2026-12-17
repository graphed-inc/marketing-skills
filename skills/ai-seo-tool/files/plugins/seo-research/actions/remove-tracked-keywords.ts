import { action } from "@graphed/cloud-sdk";
import { trackKeywordsInput } from "../inputs.js";
import { removeTrackedKeywordsWorkflow } from "../workflows/remove-tracked-keywords.js";

export default action(
  { input: trackKeywordsInput },
  removeTrackedKeywordsWorkflow,
);
