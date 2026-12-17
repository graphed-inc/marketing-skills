import type { AdsMutate, AdsOperation } from "./ads-writer.js";
import type { Budget, Group } from "./account-state.js";
import { brandBlock, normKey } from "./brand-guard.js";
import { isWarehouseStale } from "./dates.js";
import type {
  Change,
  Keyword,
  Metrics,
  Overview,
  SearchTerm,
} from "./domain-shared.js";
import type { Settings } from "./settings-shared.js";

export type GuardState = {
  lagHours: number | null;
  negatives: number;
  budgets: number;
  attempts?: number;
  operations?: number;
  overview?: Overview;
  groups?: Group[];
  keywords?: Keyword[];
  campaignBudgets?: Budget[];
  terms?: SearchTerm[];
  winners?: (Metrics & { adGroupId: string })[];
};

export function blocksTargetKeyword(term: string, target: string) {
  const a = normKey(term),
    b = normKey(target);
  return Boolean(a && b && (a.includes(b) || b.includes(a)));
}

export function budgetStepExceeded(
  current: number,
  next: number,
  maxShift: number,
) {
  return current <= 0
    ? next > 0
    : Math.abs(next - current) / current > maxShift + 1e-9;
}

export function meetsDemotion(config: Settings, row: Metrics) {
  return (
    row.spend >= config.thresholds.demoteMinSpend &&
    (row.cpa === null ||
      row.cpa >=
        config.thresholds.winnersTargetCpa *
          config.thresholds.demoteCpaMultiple)
  );
}

export function meetsPromotion(config: Settings, term: SearchTerm) {
  return (
    term.campaign === "testing" &&
    term.conversions >= config.thresholds.minConversions &&
    term.cpa !== null &&
    term.cpa <= config.thresholds.targetCpa
  );
}

function guardBudget(
  config: Settings,
  change: Extract<Change, { kind: "budget" }>,
  state: GuardState,
) {
  if (state.budgets >= config.caps.budgets) return "budget_move_cap";
  const budgets = state.campaignBudgets ?? [];
  const testing = budgets.filter(
    ({ campaignId }) => campaignId === config.campaigns.testing,
  );
  const winners = budgets.filter(
    ({ campaignId }) => campaignId === config.campaigns.winners,
  );
  const brand = budgets.filter(
    ({ campaignId }) => campaignId === config.campaigns.brand,
  );
  const [from] = testing,
    [to] = winners,
    [protectedBudget] = brand;
  if (
    !from ||
    !to ||
    !protectedBudget ||
    testing.length !== 1 ||
    winners.length !== 1 ||
    brand.length !== 1 ||
    from.budgetId !== change.budgetId ||
    to.budgetId !== change.counter.budgetId ||
    budgets.filter(({ budgetId }) => budgetId === from.budgetId).length !== 1 ||
    budgets.filter(({ budgetId }) => budgetId === to.budgetId).length !== 1
  )
    return "invalid_scope";
  if (
    ![change.nextDaily, change.counter.nextDaily].every(
      (value) => Number.isFinite(value) && value >= 0,
    )
  )
    return "invalid_scope";
  const combined = change.nextDaily + change.counter.nextDaily;
  if (
    combined > from.daily + to.daily + 1e-6 ||
    combined + protectedBudget.daily > config.caps.maxTotalBudget + 1e-6
  )
    return "budget_cap";
  if (
    budgetStepExceeded(
      from.daily,
      change.nextDaily,
      config.caps.maxDailyShift,
    ) ||
    budgetStepExceeded(
      to.daily,
      change.counter.nextDaily,
      config.caps.maxDailyShift,
    )
  )
    return "budget_step";
  return null;
}

export function guardProposal(
  config: Settings,
  change: Change,
  state: GuardState,
): string | null {
  const { testing, winners, brand } = config.campaigns;
  if (
    brand &&
    (change.campaignId === brand ||
      (change.kind === "budget" && change.counter.campaignId === brand))
  )
    return "brand_protection";
  if (
    !testing ||
    !winners ||
    !brand ||
    !config.customerId ||
    new Set([testing, winners, brand]).size !== 3
  )
    return "campaigns_not_configured";
  if (state.lagHours === null || isWarehouseStale(state.lagHours))
    return "warehouse_stale";
  if ((state.attempts ?? 0) >= config.caps.writes) return "write_cap";
  const operationCount =
    change.kind === "promote" ? 4 : change.kind === "budget" ? 2 : 1;
  if ((state.operations ?? 0) + operationCount > config.caps.operations)
    return "api_budget";
  if (
    state.overview &&
    [testing, winners].some(
      (id) =>
        state.overview?.health.find(({ campaignId }) => id === campaignId)
          ?.status !== "healthy",
    )
  )
    return "safeguard";
  if (change.kind === "budget") {
    if (change.campaignId !== testing || change.counter.campaignId !== winners)
      return "invalid_scope";
    return guardBudget(config, change, state);
  }
  if (change.kind === "pause" || change.kind === "seed") {
    if (
      change.campaignId !== (change.kind === "pause" ? winners : testing) ||
      !state.groups?.some(
        (group) =>
          group.campaignId === change.campaignId &&
          group.adGroupId === change.adGroupId,
      )
    )
      return "invalid_scope";
    if (change.kind === "pause") {
      if (
        state.groups.filter(({ campaignId }) => campaignId === winners)
          .length <= 1
      )
        return "last_winners_group";
      const stats = state.winners?.find(
        ({ adGroupId }) => adGroupId === change.adGroupId,
      );
      return stats && meetsDemotion(config, stats) ? null : "below_threshold";
    }
  }
  const branded = brandBlock(config, change.term);
  if (branded) return branded;
  const negative = change.kind === "negative";
  const group = change.kind === "promote" ? undefined : change.adGroupId;
  if (
    negative &&
    ((change.campaignId === testing && group) ||
      (change.campaignId === winners &&
        (!group ||
          !state.groups?.some(
            (row) => row.adGroupId === group && row.campaignId === winners,
          ))) ||
      (change.campaignId !== testing && change.campaignId !== winners))
  )
    return "invalid_scope";
  if (
    (negative || change.kind === "promote") &&
    state.negatives >= config.caps.negatives
  )
    return "negative_cap";
  if (change.kind === "promote") {
    if (
      change.campaignId !== winners ||
      !state.terms?.some(
        (row) =>
          normKey(row.term) === normKey(change.term) &&
          meetsPromotion(config, row),
      )
    )
      return "below_threshold";
  }
  if (
    negative &&
    state.terms?.some(
      (term) =>
        term.campaignId === change.campaignId &&
        normKey(term.term) === normKey(change.term) &&
        term.conversions > 0,
    )
  )
    return "converting_term";
  const existing = state.keywords ?? [];
  const scope = existing.filter(
    (keyword) =>
      keyword.campaignId === change.campaignId &&
      (!group || !keyword.adGroupId || group === keyword.adGroupId),
  );
  if (
    negative &&
    scope.some(
      (keyword) =>
        !keyword.negative && blocksTargetKeyword(change.term, keyword.term),
    )
  )
    return "blocks_target_keyword";
  if (
    !negative &&
    scope.some(
      (keyword) =>
        keyword.negative && blocksTargetKeyword(change.term, keyword.term),
    )
  )
    return "blocked_by_negative";
  if (
    change.kind === "seed" &&
    existing.some(
      (keyword) =>
        keyword.campaignId === testing &&
        !keyword.negative &&
        normKey(keyword.term) === normKey(change.term),
    )
  )
    return "already_exists";
  if (
    change.kind === "promote" &&
    existing.some(
      (keyword) =>
        keyword.campaignId === testing &&
        keyword.negative &&
        normKey(keyword.term) === normKey(change.term),
    )
  )
    return "already_exists";
  if (
    scope.some(
      (keyword) =>
        keyword.negative === negative &&
        normKey(keyword.term) === normKey(change.term) &&
        (negative || keyword.matchType === change.matchType),
    )
  )
    return "already_exists";
  // Last, because an export needs every other check but no ad copy.
  if (
    change.kind === "promote" &&
    (!config.creative ||
      new Set(config.creative.headlines.map(normKey)).size < 3)
  )
    return "creative_required";
  return null;
}

export function buildMutate(config: Settings, change: Change): AdsMutate {
  const root = `customers/${config.customerId}`;
  const operations: AdsOperation[] = [];
  if (change.kind === "budget") {
    for (const { budgetId, nextDaily } of [change, change.counter])
      operations.push({
        campaignBudgetOperation: {
          update: {
            resourceName: `${root}/campaignBudgets/${budgetId}`,
            amountMicros: Math.round(nextDaily * 1e6),
          },
          updateMask: "amount_micros",
        },
      });
  } else if (change.kind === "pause") {
    operations.push({
      adGroupOperation: {
        update: {
          resourceName: `${root}/adGroups/${change.adGroupId}`,
          status: "PAUSED",
        },
        updateMask: "status",
      },
    });
  } else {
    const keyword = { text: change.term, matchType: change.matchType };
    if (change.kind === "negative" && change.adGroupId) {
      operations.push({
        adGroupCriterionOperation: {
          create: {
            adGroup: `${root}/adGroups/${change.adGroupId}`,
            negative: true,
            keyword,
          },
        },
      });
    } else if (change.kind === "negative") {
      operations.push({
        campaignCriterionOperation: {
          create: {
            campaign: `${root}/campaigns/${change.campaignId}`,
            negative: true,
            keyword,
          },
        },
      });
    } else if (change.kind === "seed") {
      operations.push({
        adGroupCriterionOperation: {
          create: {
            adGroup: `${root}/adGroups/${change.adGroupId}`,
            status: "ENABLED",
            keyword,
          },
        },
      });
    } else {
      const creative = config.creative;
      if (!creative) throw new Error("Promotion creative is required.");
      const adGroup = `${root}/adGroups/-1`;
      const headlines = [
        ...new Map(
          creative.headlines.map((text) => [normKey(text), text]),
        ).values(),
      ]
        .slice(0, 15)
        .map((text, index) =>
          index === 0 ? { text, pinnedField: "HEADLINE_1" as const } : { text },
        );
      operations.push(
        {
          campaignCriterionOperation: {
            create: {
              campaign: `${root}/campaigns/${config.campaigns.testing}`,
              negative: true,
              keyword,
            },
          },
        },
        {
          adGroupOperation: {
            create: {
              resourceName: adGroup,
              name: change.adGroup,
              campaign: `${root}/campaigns/${change.campaignId}`,
              status: "ENABLED",
              type: "SEARCH_STANDARD",
            },
          },
        },
        {
          adGroupCriterionOperation: {
            create: { adGroup, status: "ENABLED", keyword },
          },
        },
        {
          adGroupAdOperation: {
            create: {
              adGroup,
              status: "ENABLED",
              ad: {
                finalUrls: [creative.landingPage],
                responsiveSearchAd: {
                  headlines,
                  descriptions: creative.descriptions.map((text) => ({ text })),
                },
              },
            },
          },
        },
      );
    }
  }
  return { mutateOperations: operations, validateOnly: false };
}
