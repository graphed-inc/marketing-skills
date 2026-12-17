import { action } from "@graphed/cloud-sdk";
import { searchConsoleInput } from "../inputs.js";
import { importTrackedKeywordsWorkflow } from "../workflows/import-tracked-keywords.js";

export default action(
  { input: searchConsoleInput, confirm: true },
  importTrackedKeywordsWorkflow,
);
