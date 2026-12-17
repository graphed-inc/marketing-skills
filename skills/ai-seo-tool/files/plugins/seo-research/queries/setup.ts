import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { SeoContext } from "../inputs.js";
import { setupSteps } from "../setup-shared.js";
import { readSetup } from "../setup-storage.js";

export default query(
  { input: z.strictObject({ statusOnly: z.boolean().optional() }) },
  async ({ statusOnly }, ctx: Pick<SeoContext, "sql" | "settings">) => {
    if (!statusOnly) return readSetup(ctx.sql, ctx.settings);
    const [saved] = await ctx.sql<{ step: string | null }>`
      SELECT state->>'step' AS step FROM "seo-research".setup WHERE id = 'install'
    `;
    return {
      step: saved ? z.enum(setupSteps).nullable().parse(saved.step) : "site",
    };
  },
);
