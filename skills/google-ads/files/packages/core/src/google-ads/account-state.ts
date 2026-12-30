import type { AdsClient } from "./client";
import type { ClientConfig } from "./types";
import { quoteNumericId, schemaFromClient, warehouseQuery } from "./warehouse";

export type EnabledAdGroup = {
  adGroupId: string;
  status: string;
};

export type CampaignBudget = {
  campaignId: string;
  daily: number;
  resourceName: string;
};

type AdsSearch = Pick<AdsClient, "search">;

type CampaignBudgetRow = {
  campaign?: { id?: string };
  campaignBudget?: {
    resourceName?: string;
    amountMicros?: string | number;
  };
};

export async function listEnabledAdGroups(
  client: ClientConfig,
  campaign: string,
): Promise<EnabledAdGroup[]> {
  const schema = schemaFromClient(client);
  if (!schema) return [];
  const campaignKey = quoteNumericId(campaign, "campaign id");
  const result = await warehouseQuery(`SELECT
      toString(id) AS ad_group_id,
      status
    FROM ${schema}.ad_group_history
    WHERE _fivetran_active = 1
      AND toString(campaign_id) = '${campaignKey}'
      AND upper(status) = 'ENABLED'`);
  return result.results
    .map((row) => ({
      adGroupId: String(row.ad_group_id ?? ""),
      status: String(row.status ?? ""),
    }))
    .filter((row) => row.adGroupId);
}

/**
 * Budgets straight from Google Ads. The warehouse can be hours old, and a
 * write must not raise back a budget a person just cut.
 */
export async function listCampaignBudgets(
  campaignIds: string[],
  ads: AdsSearch,
): Promise<CampaignBudget[]> {
  if (campaignIds.length === 0) return [];
  const keys = campaignIds.map((id) => quoteNumericId(id, "campaign id"));
  const rows = await ads.search<CampaignBudgetRow>(`
    SELECT campaign.id, campaign_budget.resource_name, campaign_budget.amount_micros
    FROM campaign
    WHERE campaign.id IN (${keys.join(", ")})`);
  return rows
    .map((row) => {
      const campaignId = row.campaign?.id ? String(row.campaign.id) : "";
      const resourceName = row.campaignBudget?.resourceName ?? "";
      const micros = Number(row.campaignBudget?.amountMicros ?? 0);
      return {
        campaignId,
        daily: Number.isFinite(micros) ? micros / 1_000_000 : 0,
        resourceName,
      };
    })
    .filter((row) => row.campaignId && row.resourceName);
}
