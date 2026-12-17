import { action } from "@graphed/cloud-sdk";
import { attemptKey, confirmed, mutationConcurrency } from "../inputs.js";
import { draftBrand } from "../workflows/setup.js";

export default action(
  {
    input: confirmed.extend({ attempt: attemptKey }),
    confirm: true,
    concurrency: mutationConcurrency,
  },
  draftBrand,
);
