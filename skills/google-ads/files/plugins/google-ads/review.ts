import type { QueryTools } from "@graphed/cloud-sdk";
import {
  groupMetrics,
  listCampaignBudgets,
  listEnabledAdGroups,
} from "./account-state.js";
import { normKey } from "./brand-guard.js";
import { candidates, classify, parseJudgments } from "./classify.js";
import type { Draft, SearchTerm } from "./domain-shared.js";
import { listKeywords } from "./keywords.js";
import {
  blocksTargetKeyword,
  guardProposal,
  meetsDemotion,
  meetsPromotion,
} from "./proposals.js";
import { getScoreboard } from "./scoreboard.js";
import { listTermTotals } from "./search-terms.js";
import type { Settings } from "./settings-shared.js";
import { sourceReader } from "./warehouse.js";

/** `only` names the terms to read, for checking approved changes again. */
export async function collectReview(
  config: Settings,
  tools: QueryTools,
  only?: string[],
) {
  const source = await sourceReader(tools.warehouse, config.warehouseSchema);
  const overview = await getScoreboard(source, config);
  const range =
    overview.start && overview.end
      ? { start: overview.start, end: overview.end }
      : null;
  const [terms, keywords, groups, campaignBudgets, winners] = await Promise.all(
    [
      range ? listTermTotals(source, config, range, only) : [],
      listKeywords(source, config),
      listEnabledAdGroups(source, config),
      listCampaignBudgets(source),
      range
        ? groupMetrics(source, config.campaigns.winners, range.start, range.end)
        : [],
    ],
  );
  return {
    overview,
    terms,
    keywords,
    groups,
    campaignBudgets,
    winners,
    candidates: candidates(config, terms, keywords),
  };
}

export function planReview(
  config: Settings,
  data: Awaited<ReturnType<typeof collectReview>>,
  judgmentsJson: import("@graphed/cloud-sdk").WarehouseValue = [],
) {
  const { overview, keywords, groups, campaignBudgets, winners } = data;
  const options = {
    lagHours: overview.lagHours,
    overview,
    groups,
    keywords,
    campaignBudgets,
    winners,
    negatives: 0,
    budgets: 0,
  };
  const names = (id: string, fallback: string) =>
    overview.scoreboard.find(({ campaignId }) => campaignId === id)?.name ??
    fallback;
  const ids = config.campaigns;
  const testing = {
    campaignId: ids.testing,
    campaign: names(ids.testing, "Testing"),
  };
  const winner = {
    campaignId: ids.winners,
    campaign: names(ids.winners, "Winners"),
  };
  const judgments = new Map(
    parseJudgments(judgmentsJson, data.candidates).map((verdict) => [
      verdict.term,
      verdict,
    ]),
  );
  const terms = data.terms.map(
    (row): SearchTerm => ({
      ...row,
      classification: classify(
        config,
        row.term,
        keywords,
        judgments.get(row.term),
      ),
    }),
  );
  const drafts: Draft[] = [];
  let operations = 0;
  const seen = new Set<string>();
  const add = (draft: Draft) => {
    const { change } = draft;
    const guard = guardProposal(config, change, {
      ...options,
      terms,
      attempts: drafts.length,
      operations,
    });
    // Creative is required by the writer. A manual keyword export can still be reviewed.
    if (guard && !(guard === "creative_required" && change.kind === "promote"))
      return;
    drafts.push(draft);
    operations +=
      change.kind === "promote" ? 4 : change.kind === "budget" ? 2 : 1;
    if (change.kind === "negative" || change.kind === "promote")
      options.negatives++;
    if (change.kind === "budget") options.budgets++;
    if (change.kind === "pause")
      options.groups = options.groups.filter(
        ({ adGroupId }) => adGroupId !== change.adGroupId,
      );
  };
  for (const row of terms) {
    const term = row.term.trim();
    const key = normKey(term);
    if (!term || term.length > 80 || seen.has(key)) continue;
    const evidence = {
      spend: row.spend,
      conversions: row.conversions,
      classification: row.classification,
      lookbackDays: config.thresholds.lookbackDays,
      scope: "campaign" as const,
    };
    if (
      row.classification === "irrelevant" &&
      row.conversions === 0 &&
      row.spend >= config.thresholds.wasteMinSpend
    ) {
      add({
        kind: "negative",
        change: { ...testing, kind: "negative", term, matchType: "EXACT" },
        reason: "Off-intent search term with spend and no conversions",
        evidence,
      });
      seen.add(key);
    } else if (
      row.classification === "relevant" &&
      meetsPromotion(config, row) &&
      !keywords.some(
        (keyword) =>
          keyword.negative &&
          keyword.campaignId === ids.winners &&
          blocksTargetKeyword(keyword.term, term),
      )
    ) {
      add({
        kind: "promote",
        change: {
          ...winner,
          kind: "promote",
          term,
          matchType: "EXACT",
          adGroup: `EXACT | ${term}`,
          testingCampaign: testing.campaign,
        },
        reason: "Testing term converted within the target CPA",
        evidence,
      });
      seen.add(key);
    }
  }
  for (const row of winners) {
    const group = groups.find(({ adGroupId }) => adGroupId === row.adGroupId);
    if (!group || !meetsDemotion(config, row)) continue;
    add({
      kind: "pause",
      change: { ...winner, ...group, kind: "pause" },
      reason: "Winners ad group exceeded the demotion threshold",
      evidence: {
        spend: row.spend,
        conversions: row.conversions,
        lookbackDays: config.thresholds.lookbackDays,
      },
    });
  }
  const from = campaignBudgets.find(
    ({ campaignId }) => campaignId === ids.testing,
  );
  const to = campaignBudgets.find(
    ({ campaignId }) => campaignId === ids.winners,
  );
  const winnerScore = overview.scoreboard.find(
    ({ campaignId }) => campaignId === ids.winners,
  );
  if (
    from &&
    to &&
    winnerScore?.cpa != null &&
    winnerScore.cpa <= config.thresholds.winnersTargetCpa
  ) {
    const shift =
      Math.floor(
        Math.min(from.daily, to.daily) * config.caps.maxDailyShift * 100,
      ) / 100;
    if (
      shift > 0 &&
      from.daily - shift >= Math.max(1, (from.daily + to.daily) * 0.2)
    ) {
      add({
        kind: "budget",
        change: {
          ...testing,
          kind: "budget",
          budgetId: from.budgetId,
          nextDaily: from.daily - shift,
          counter: {
            ...winner,
            budgetId: to.budgetId,
            nextDaily: to.daily + shift,
          },
        },
        reason:
          "Move budget toward Winners while preserving total spend and the Testing floor",
        evidence: {
          spend: winnerScore.spend,
          conversions: winnerScore.conversions,
        },
      });
    }
  }
  const note =
    !ids.testing || !ids.winners || !ids.brand || !config.customerId
      ? "Configure the account and all three campaign IDs."
      : overview.lagHours === null || overview.lagHours > 12
        ? "Warehouse data is missing or stale."
        : overview.health.some(
              ({ campaignId, status }) =>
                [ids.testing, ids.winners].includes(campaignId) &&
                status !== "healthy",
            )
          ? "Serving safeguard withheld changes."
          : "";
  return {
    drafts,
    terms,
    summary: `${drafts.length} proposals generated${note ? ". " + note : ""}`,
  };
}
