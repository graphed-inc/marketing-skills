import { action } from "@graphed/cloud-sdk";
import { removeListKeywordsInput } from "../lists.js";
import { removeListKeywordsWorkflow } from "../workflows/remove-list-keywords.js";

export default action(
  { input: removeListKeywordsInput },
  removeListKeywordsWorkflow,
);
