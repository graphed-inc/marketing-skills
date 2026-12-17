import { action } from "@graphed/cloud-sdk";
import { competitorList, confirmed, mutationConcurrency } from "../inputs.js";
import { runResolve } from "../workflows/setup.js";

export default action(
  {
    input: confirmed.extend({ competitors: competitorList.optional() }),
    confirm: true,
    concurrency: mutationConcurrency,
  },
  runResolve,
);
