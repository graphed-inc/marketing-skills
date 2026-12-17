import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { scheduleEstimate } from "../estimate.js";
import type { ReadContext } from "../inputs.js";
import { models } from "../settings-shared.js";
import { loadSetup } from "../storage.js";

export default query(
  { input: z.strictObject({ model: z.enum(models).optional() }) },
  async ({ model }, { db, settings }: ReadContext) => {
    const { config } = await loadSetup(db, settings);
    return scheduleEstimate(model ?? config.model);
  },
);
