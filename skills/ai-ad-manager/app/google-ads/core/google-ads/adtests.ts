import type { AdsClient } from "./client";
import type { ClientConfig } from "./types";
import { campaignId, testingActions } from "./types";
import { quoteNumericId } from "./warehouse";

// Landing-page and ad-copy tests per ad group. Each Testers ad group launches with 3 RSAs:
//   A = proven page + angle 1, B = challenger page + angle 1, C = proven page + angle 2
// so A vs B isolates the page and A vs C isolates the copy. This module reads
// ad-level results from the Ads API and decides — with evidence floors — when a
// variant (or a whole Testers ad group) can be written off.

export type AdVariant = {
  adId: string;
  adGroupId: string;
  adGroupName: string;
  status: string;
  finalUrl: string | null;
  headline1: string | null;
  headlines: string[];
  descriptions: string[];
  impressions: number;
  clicks: number;
  cost: number;
  conversions: number; // campaign-goal conversions (Testers: signals.testing_actions; Winners: account goals)
  fallback: number; // signals.fallback_action
};

export type AdGroupTest = {
  adGroupId: string;
  adGroupName: string;
  status: string;
  ads: AdVariant[];
  totals: { cost: number; clicks: number; conversions: number; fallback: number };
};

type Row = {
  adGroup?: { id?: string; name?: string; status?: string };
  adGroupAd?: {
    status?: string;
    ad?: {
      id?: string;
      finalUrls?: string[];
      responsiveSearchAd?: { headlines?: { text?: string }[]; descriptions?: { text?: string }[] };
    };
  };
  segments?: { conversionActionName?: string };
  metrics?: {
    impressions?: string | number;
    clicks?: string | number;
    costMicros?: string | number;
    conversions?: string | number;
    allConversions?: string | number;
  };
};

const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

export async function getAdTests(
  ads: Pick<AdsClient, "search">,
  client: ClientConfig,
  campaign: "testing" | "winners",
  lookbackDays = client.ad_tests.lookback_days,
): Promise<AdGroupTest[]> {
  const id = campaignId(client, campaign);
  if (!id) return [];
  const key = quoteNumericId(id, "campaign id");
  const range = `segments.date BETWEEN '${isoDaysAgo(lookbackDays)}' AND '${isoDaysAgo(0)}'`;
  const [structure, metrics, actions] = await Promise.all([
    ads.search<Row>(`SELECT ad_group.id, ad_group.name, ad_group.status, ad_group_ad.ad.id, ad_group_ad.status,
        ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions
      FROM ad_group_ad WHERE campaign.id = ${key} AND ad_group_ad.status != 'REMOVED' AND ad_group.status != 'REMOVED'`),
    ads.search<Row>(`SELECT ad_group_ad.ad.id, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
      FROM ad_group_ad WHERE campaign.id = ${key} AND ad_group_ad.status != 'REMOVED' AND ${range}`),
    ads.search<Row>(`SELECT ad_group_ad.ad.id, segments.conversion_action_name, metrics.all_conversions
      FROM ad_group_ad WHERE campaign.id = ${key} AND ad_group_ad.status != 'REMOVED' AND ${range} AND metrics.all_conversions > 0`),
  ]);
  const fallbackName = client.signals.fallback_action.toLowerCase();
  const byAd = new Map<string, AdVariant>();
  for (const r of structure) {
    const ad = r.adGroupAd?.ad;
    if (!ad?.id) continue;
    const headlines = (ad.responsiveSearchAd?.headlines ?? []).map((h) => h.text ?? "").filter(Boolean);
    byAd.set(String(ad.id), {
      adId: String(ad.id),
      adGroupId: String(r.adGroup?.id ?? ""),
      adGroupName: r.adGroup?.name ?? "",
      status: r.adGroupAd?.status ?? "UNKNOWN",
      finalUrl: ad.finalUrls?.[0] ?? null,
      headline1: headlines[0] ?? null,
      headlines,
      descriptions: (ad.responsiveSearchAd?.descriptions ?? []).map((d) => d.text ?? "").filter(Boolean),
      impressions: 0,
      clicks: 0,
      cost: 0,
      conversions: 0,
      fallback: 0,
    });
  }
  for (const r of metrics) {
    const v = byAd.get(String(r.adGroupAd?.ad?.id ?? ""));
    if (!v) continue;
    v.impressions += Number(r.metrics?.impressions ?? 0);
    v.clicks += Number(r.metrics?.clicks ?? 0);
    v.cost += Number(r.metrics?.costMicros ?? 0) / 1e6;
    v.conversions += Number(r.metrics?.conversions ?? 0);
  }
  for (const r of actions) {
    const v = byAd.get(String(r.adGroupAd?.ad?.id ?? ""));
    if (v && (r.segments?.conversionActionName ?? "").toLowerCase() === fallbackName) {
      v.fallback += Number(r.metrics?.allConversions ?? 0);
    }
  }
  const groups = new Map<string, AdGroupTest>();
  for (const r of structure) {
    const gid = String(r.adGroup?.id ?? "");
    if (!gid || groups.has(gid)) continue;
    groups.set(gid, {
      adGroupId: gid,
      adGroupName: r.adGroup?.name ?? "",
      status: r.adGroup?.status ?? "UNKNOWN",
      ads: [],
      totals: { cost: 0, clicks: 0, conversions: 0, fallback: 0 },
    });
  }
  for (const v of byAd.values()) {
    const g = groups.get(v.adGroupId);
    if (!g) continue;
    g.ads.push(v);
    g.totals.cost += v.cost;
    g.totals.clicks += v.clicks;
    g.totals.conversions += v.conversions;
    g.totals.fallback += v.fallback;
  }
  return [...groups.values()];
}

const cpa = (v: { cost: number; conversions: number }) => (v.conversions > 0 ? v.cost / v.conversions : null);

/**
 * Can this ad be paused? Evidence floors (client.ad_tests):
 *  - never the last ENABLED ad in its ad group;
 *  - EITHER it spent ≥ min_spend_per_ad with 0 conversions while a sibling has
 *    ≥ min_winner_conversions (the sibling proves the ad group CAN convert, so
 *    the page/copy is the difference);
 *  - OR both it and the best sibling have ≥ 2 conversions and its CPA is
 *    ≥ cpa_multiple × the best sibling's.
 * No conversions anywhere in the group → no ad verdict yet (a group-level
 * write-off is a separate decision).
 */
export function adPauseVerdict(
  client: ClientConfig,
  group: AdGroupTest,
  adId: string,
): { ok: boolean; reason: string } {
  const cfg = client.ad_tests;
  const target = group.ads.find((a) => a.adId === adId);
  if (!target) return { ok: false, reason: "ad not in this ad group" };
  if (target.status !== "ENABLED") return { ok: false, reason: `ad is ${target.status}` };
  const siblings = group.ads.filter((a) => a.adId !== adId && a.status === "ENABLED");
  if (siblings.length === 0) return { ok: false, reason: "last enabled ad in the ad group" };
  const best = [...siblings].sort((a, b) => b.conversions - a.conversions || (cpa(a) ?? 1e12) - (cpa(b) ?? 1e12))[0];
  if (target.conversions === 0) {
    if (best.conversions < cfg.min_winner_conversions) {
      return { ok: false, reason: `no sibling has ${cfg.min_winner_conversions}+ conversions yet — too early to call` };
    }
    if (target.cost < cfg.min_spend_per_ad) {
      return { ok: false, reason: `spent $${target.cost.toFixed(0)} < $${cfg.min_spend_per_ad} floor` };
    }
    return { ok: true, reason: `$${target.cost.toFixed(0)} spent, 0 conversions, while ${best.headline1 ?? best.adId} (${best.finalUrl}) has ${best.conversions}` };
  }
  const tc = cpa(target);
  const bc = cpa(best);
  if (target.conversions >= 2 && best.conversions >= 2 && tc != null && bc != null && tc >= cfg.cpa_multiple * bc) {
    return { ok: true, reason: `CPA $${tc.toFixed(0)} is ≥ ${cfg.cpa_multiple}× the best variant's $${bc.toFixed(0)}` };
  }
  return { ok: false, reason: "not enough evidence against this variant" };
}

/** Testers ad-group write-off: a whole theme that spent real money and produced nothing. */
export function adGroupWriteOffVerdict(
  client: ClientConfig,
  group: AdGroupTest,
  enabledGroups: number,
): { ok: boolean; reason: string } {
  const cfg = client.ad_tests;
  if (group.status !== "ENABLED") return { ok: false, reason: `ad group is ${group.status}` };
  if (enabledGroups <= 1) return { ok: false, reason: "last enabled ad group in the campaign" };
  const t = group.totals;
  if (t.conversions > 0 || t.fallback > 0) {
    return { ok: false, reason: `${t.conversions} ${testingActions(client).join("/")} + ${t.fallback} ${client.signals.fallback_action} — it is producing` };
  }
  if (t.cost < cfg.group_writeoff_spend) {
    return { ok: false, reason: `spent $${t.cost.toFixed(0)} < $${cfg.group_writeoff_spend} write-off floor` };
  }
  return { ok: true, reason: `$${t.cost.toFixed(0)} in ${cfg.group_writeoff_days}d with 0 conversions and 0 ${client.signals.fallback_action}` };
}

/** Best-performing enabled ad in a group: most conversions, then lowest CPA, then most clicks. */
export function bestVariant(group: AdGroupTest): AdVariant | null {
  const enabled = group.ads.filter((a) => a.status === "ENABLED");
  if (!enabled.length) return null;
  return [...enabled].sort((a, b) =>
    b.conversions - a.conversions ||
    b.fallback - a.fallback ||
    (cpa(a) ?? 1e12) - (cpa(b) ?? 1e12) ||
    b.clicks - a.clicks)[0];
}
