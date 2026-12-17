import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { microsPerCredit } from "../ai-cost.js";
import type { ReadContext } from "../inputs.js";
import { usage } from "../ledger.js";
import { readSetup } from "../storage.js";

export default query(
  { input: z.object({}) },
  async (_input, { db, settings }: ReadContext) => {
    const [totals, saved] = await Promise.all([
      usage(db),
      readSetup(db, settings),
    ]);
    return {
      ...totals,
      credits: totals.billedMicros / microsPerCredit,
      estimatedCredits: totals.estimatedMicros / microsPerCredit,
      dailyCreditLimit: saved.settings.dailyCreditLimit,
    };
  },
);
