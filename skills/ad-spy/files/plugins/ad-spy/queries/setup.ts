import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { empty, type Context } from "../inputs.js";
import { setupSteps } from "../setup.js";
import { readSetupConfig } from "../setup-storage.js";

export default query(
  { input: empty.extend({ includeAttempt: z.boolean().optional() }) },
  async ({ includeAttempt }, ctx: Context) => ({
    ...(await readSetupConfig(ctx, includeAttempt)),
    steps: setupSteps,
  }),
);
