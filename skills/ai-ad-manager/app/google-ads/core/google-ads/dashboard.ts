import { adGroupWriteOffVerdict, adPauseVerdict, getAdTests } from "./adtests";
import { createAdsClient } from "./client";
import { loadClientConfig } from "./config";
import { isWarehouseStale, WAREHOUSE_STALE_HOURS } from "./dates";
import { getServingHealth } from "./health";
import { formatDroppedNameListNote } from "./name-list";
import { campaignBreakdown, totalsForWindow } from "./overview";
import { getScoreboard } from "./scoreboard";
import { getRun, listActions, listRuns } from "./store";
import { parseStoredTrace } from "./trace";
import { campaignId, writesEnabled } from "./types";
import { warehouseConfigured } from "./warehouse";

// Adaptation of the kit's Next.js page (packages/dashboard/app/
// google-ads/page.tsx): the same data, returned as JSON for the ad manager's
// static dashboard (public/index.html, #gagent). Loaded by src/server.js via
// tsx's tsImport so the web service reuses the agent's own code paths.

export async function overviewData() {
  const client = loadClientConfig();
  const schema = client.metrics.googleAdsSchema.trim();
  let boardError: string | null = null;
  const board =
    schema && warehouseConfigured()
      ? await getScoreboard(client, [7, 30], "campaign").catch((error: unknown) => {
          boardError = error instanceof Error ? error.message : "warehouse error";
          return null;
        })
      : null;
  const health = board ? await getServingHealth(client).catch(() => null) : null;
  const lagHours = board?.warehouseLagHours ?? null;

  return {
    client: {
      key: client.client_key,
      displayName: client.display_name,
      customerId: client.google_ads.customer_id,
      schema: schema || null,
      campaigns: {
        testing: { id: campaignId(client, "testing"), name: client.campaigns.testing_campaign_name },
        winners: { id: campaignId(client, "winners"), name: client.campaigns.winners_campaign_name },
        brand: { id: campaignId(client, "brand"), name: client.campaigns.brand_protection_campaign_name },
      },
      thresholds: client.thresholds,
      winnersGuardrails: client.winners_guardrails,
      budget: client.budget,
      agent: client.agent,
      promotion: {
        landingPageUrl: client.promotion.landing_page_url,
        brandHeadline: client.promotion.brand_headline,
        headlinePool: client.promotion.headline_pool,
        descriptions: client.promotion.descriptions,
        competitorPolicy: client.promotion.competitor_policy,
        competitorNames: client.promotion.competitor_names,
        brandTerms: client.promotion.brand_terms,
      },
      signals: client.signals,
      adTests: client.ad_tests,
      landingPages: client.landing_pages,
      writesEnabled: writesEnabled(client),
      nameListDrops: client.nameListDrops,
      nameListNote: client.nameListDrops.length
        ? formatDroppedNameListNote(client.nameListDrops)
        : null,
    },
    warehouse: {
      configured: warehouseConfigured(),
      asOfDate: board?.asOfDate ?? null,
      lagHours,
      stale: isWarehouseStale(lagHours),
      staleHours: WAREHOUSE_STALE_HOURS,
      error: boardError,
    },
    d7: board ? totalsForWindow(board.rows, 7) : null,
    d30: board ? totalsForWindow(board.rows, 30) : null,
    daily: board?.daily ?? [],
    campaigns: board ? campaignBreakdown(board.rows) : [],
    health,
  };
}

export async function sessionsData(selectedId?: string) {
  const client = loadClientConfig();
  const runs = await listRuns(client.client_key, 40);
  const runId = selectedId ?? runs[0]?.id;
  const selected = runId ? await getRun(runId, client.client_key) : undefined;
  const actions = selected ? await listActions(selected.id) : [];
  return {
    runs,
    selected: selected
      ? {
          id: selected.id,
          startedAt: selected.started_at,
          finishedAt: selected.finished_at,
          status: selected.status,
          dryRun: selected.dry_run,
          report: selected.report,
          trace: parseStoredTrace(selected.messages),
        }
      : null,
    actions,
  };
}

/** Ad / landing-page variant tests for the dashboard (Ads API, read-only). */
export async function adTestsData() {
  const client = loadClientConfig();
  const ads = await createAdsClient(client, 50);
  if (!ads) return { available: false, reason: "ads_credentials_missing", campaigns: [] };
  const out = [];
  for (const role of ["testing", "winners"] as const) {
    if (!campaignId(client, role)) continue;
    const groups = await getAdTests(ads, client, role);
    const enabled = groups.filter((g) => g.status === "ENABLED").length;
    out.push({
      role,
      name: role === "testing" ? client.campaigns.testing_campaign_name : client.campaigns.winners_campaign_name,
      groups: groups.map((g) => ({
        ...g,
        writeOff: role === "testing" ? adGroupWriteOffVerdict(client, g, enabled) : null,
        ads: g.ads.map((a) => ({ ...a, pause: adPauseVerdict(client, g, a.adId) })),
      })),
    });
  }
  return { available: true, lookbackDays: client.ad_tests.lookback_days, campaigns: out };
}
