import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { maxRetagAds } from "../budget.js";
import { confirmed, adIdentifier, mutationConcurrency } from "../inputs.js";
import { runRetag } from "../workflows/pull.js";

export default action(
  {
    input: confirmed
      .omit({ attempt: true })
      .extend({ ids: z.array(adIdentifier).max(maxRetagAds).default([]) }),
    confirm: true,
    concurrency: mutationConcurrency,
  },
  runRetag,
);
