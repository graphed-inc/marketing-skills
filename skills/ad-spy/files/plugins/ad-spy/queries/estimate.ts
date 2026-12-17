import { and, count, inArray } from "drizzle-orm";
import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import {
  brandDraftEstimate,
  conceptsEstimate,
  estimatePull,
  estimateResearch,
  estimateResolve,
  microsPerCredit,
  maxResearchAds,
} from "../budget.js";
import {
  competitorList,
  draftSettings,
  empty,
  type Context,
} from "../inputs.js";
import { readResearch } from "../gaps.js";
import { readBuyerResearch } from "../buyer-research-storage.js";
import { setupSettings } from "../setup.js";
import { readSetup, workspaceSettings } from "../setup-storage.js";
import { ads } from "../tables.js";
import { spentToday } from "../usage-storage.js";

const input = empty.extend({
  draft: draftSettings.optional(),
  competitors: competitorList.optional(),
  exa: z.boolean().optional(),
  setup: z.boolean().optional(),
  rebuildNeeds: z.boolean().optional(),
});

export default query({ input }, async (input, ctx: Context) => {
  const state = await readSetup(ctx);
  // The default estimate follows the active research wizard. Workspace
  // callers can explicitly request the settings used outside setup.
  const inSetup =
    (input.setup ?? (!input.draft && state.step === "research")) &&
    state.step !== "done";
  const config =
    input.draft ??
    (inSetup ? setupSettings(state.values) : await workspaceSettings(ctx));
  const exa = input.exa ?? state.values.exa;
  const rebuildNeeds = input.rebuildNeeds ?? (inSetup && state.values.rebuildNeeds);
  const [spent, known, evidence, previous] = await Promise.all([
    spentToday(ctx.db),
    ctx.db
      .select({ competitor: ads.competitor, platform: ads.platform, count: count() })
      .from(ads)
      .where(and(
        inArray(ads.competitor, config.competitors.map(({ domain }) => domain)),
        inArray(ads.platform, config.platforms),
      ))
      .groupBy(ads.competitor, ads.platform),
    readBuyerResearch(ctx.db, {
      config,
      exa,
      categoryHint: inSetup ? state.values.category : "",
    }),
    rebuildNeeds ? null : readResearch(ctx.db, config.brand.domain),
  ]);
  const quiet = estimatePull(config, "quiet", known);
  return {
    pull: estimatePull(config, "first", known),
    quietPull: quiet,
    research: estimateResearch(
      exa,
      evidence ? known.reduce((sum, row) => sum + row.count, 0) : maxResearchAds,
      evidence?.voices.length,
      Boolean(previous),
    ),
    concepts: conceptsEstimate,
    brandDraft: brandDraftEstimate,
    resolve: estimateResolve((input.competitors ?? config.competitors).length),
    scheduled: {
      enabled: config.dailyPull,
      quietPerDay: config.dailyPull ? quiet.credits : 0,
      quietPerMonth: config.dailyPull
        ? Math.round(quiet.credits * 30 * microsPerCredit) / microsPerCredit
        : 0,
      maxPerDay: config.dailyPull
        ? Math.min(config.dailyCreditLimit, quiet.maxCredits)
        : 0,
      maxPerMonth: config.dailyPull
        ? Math.round(
            Math.min(config.dailyCreditLimit, quiet.maxCredits) *
              30 *
              microsPerCredit,
          ) / microsPerCredit
        : 0,
    },
    dailyCreditLimit: config.dailyCreditLimit,
    spentToday: spent / microsPerCredit,
    remainingToday:
      Math.max(0, config.dailyCreditLimit * microsPerCredit - spent) /
      microsPerCredit,
  };
});
