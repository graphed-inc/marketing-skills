import { action } from "@graphed/cloud-sdk";
import { firstCheckInput } from "../setup.js";
import { firstCheck } from "../workflows/check.js";

export default action(
  {
    input: firstCheckInput,
    confirm: true,
    concurrency: { key: "ai-search-check", limit: 1 },
  },
  firstCheck,
);
