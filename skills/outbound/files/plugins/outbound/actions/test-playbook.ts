import { action } from "@graphed/cloud-sdk";
import { concurrency, testInput } from "../inputs.js";
import { testerWorkflow } from "../workflows/draft.js";

export default action(
  { input: testInput, concurrency, confirm: true },
  testerWorkflow,
);
