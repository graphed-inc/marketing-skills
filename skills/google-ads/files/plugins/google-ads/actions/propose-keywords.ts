import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { listEnabledAdGroups } from "../account-state.js";
import { normKey } from "../brand-guard.js";
import type { Draft } from "../domain-shared.js";
import { type WriteContext } from "../inputs.js";
import { listKeywords } from "../keywords.js";
import { guardProposal } from "../proposals.js";
import { getScoreboard } from "../scoreboard.js";
import { readSetup, storeDrafts } from "../storage.js";
import { sourceReader } from "../warehouse.js";

const input = z.object({
  attempt: z.uuid(),
  terms: z.array(z.string().trim().min(1).max(80)).min(1).max(25),
});
export default action(
  { input },
  async ({ terms, attempt }, ctx: WriteContext) => {
    const { config } = await readSetup(ctx.db, ctx.settings);
    const source = await sourceReader(
      ctx.tools.warehouse,
      config.warehouseSchema,
    );
    const [groups, keywords, overview] = await Promise.all([
      listEnabledAdGroups(source, config),
      listKeywords(source, config),
      getScoreboard(source, config),
    ]);
    const group = groups.find(
      ({ campaignId }) => campaignId === config.campaigns.testing,
    );
    if (!group)
      throw new Error(
        "Sync an enabled Testing ad group before proposing keywords.",
      );
    const campaign =
      overview.scoreboard.find(
        ({ campaignId }) => campaignId === group.campaignId,
      )?.name ?? "Testing";
    const drafts: Draft[] = [];
    for (const term of new Set(terms.map(normKey))) {
      if (term.split(" ").length < 2) continue;
      const change = {
        ...group,
        campaign,
        kind: "seed",
        term,
        matchType: "PHRASE",
      } as const;
      if (
        guardProposal(config, change, {
          groups,
          keywords,
          lagHours: overview.lagHours,
          negatives: 0,
          budgets: 0,
          attempts: drafts.length,
        })
      )
        continue;
      drafts.push({
        kind: "seed",
        change,
        reason: "Selected for Testing during setup",
        evidence: { note: "Operator-selected keyword" },
      });
    }
    if (!drafts.length)
      throw new Error(
        "No selected keywords passed the proposal guards. Check sync freshness, campaign IDs, brand terms, and existing keywords.",
      );
    const count = await ctx.db.transaction((db) =>
      storeDrafts(db, config, "seed:" + attempt, drafts),
    );
    return { count };
  },
);
