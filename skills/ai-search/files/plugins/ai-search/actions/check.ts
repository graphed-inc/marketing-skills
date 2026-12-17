import { action } from "@graphed/cloud-sdk";
import { projectInput } from "../inputs.js";
import { runCheck } from "../workflows/check.js";

export default action(
  {
    input: projectInput,
    confirm: true,
    concurrency: { key: "ai-search-check", limit: 1 },
  },
  runCheck,
);
