import type { Settings } from "./settings-shared.js";
import type { SourceReader } from "./warehouse.js";
import { metrics, totals, dateRange } from "./scoreboard.js";
import { num } from "./dates.js";

export type Group = { campaignId: string; adGroupId: string; adGroup: string };
export type Budget = { campaignId: string; budgetId: string; daily: number };
export async function listEnabledAdGroups(
  source: SourceReader | null,
  config: Settings,
): Promise<Group[]> {
  if (!source?.has("ad_group_history")) return [];
  const rows = await source.read(
    `SELECT toString(id) AS group_id, name, toString(campaign_id) AS campaign_id
    FROM ${source.table("ad_group_history")} WHERE _fivetran_active = 1 AND upper(status) = 'ENABLED'
    AND toString(campaign_id) IN {ids:Array(String)} ORDER BY id`,
    { ids: Object.values(config.campaigns).filter(Boolean) },
  );
  return rows.map((row) => ({
    campaignId: String(row.campaign_id),
    adGroupId: String(row.group_id),
    adGroup: String(row.name),
  }));
}

export async function listCampaignBudgets(
  source: SourceReader | null,
): Promise<Budget[]> {
  if (!source?.has("campaign_budget_history")) return [];
  const table = source.table("campaign_budget_history");
  const direct = source.has("campaign_budget_history", "campaign_id");
  const join = source.has("campaign_history", "campaign_budget_id");
  if (!direct && !join) return [];
  const rows = await source.read(
    direct
      ? `SELECT toString(campaign_id) AS campaign_id, toString(id) AS budget_id, amount_micros
      FROM ${table} WHERE _fivetran_active = 1`
      : `SELECT toString(c.id) AS campaign_id, toString(b.id) AS budget_id, b.amount_micros AS amount_micros
      FROM ${table} b INNER JOIN ${source.table("campaign_history")} c
      ON c.campaign_budget_id = b.id AND c._fivetran_active = 1 WHERE b._fivetran_active = 1`,
  );
  return rows.flatMap((row) =>
    row.amount_micros == null || !row.budget_id
      ? []
      : [
          {
            campaignId: String(row.campaign_id),
            budgetId: String(row.budget_id),
            daily: num(row.amount_micros) / 1e6,
          },
        ],
  );
}

export async function groupMetrics(
  source: SourceReader | null,
  campaignId: string,
  start: string,
  end: string,
) {
  if (!source?.has("ad_group_stats") || !campaignId) return [];
  const rows = await source.read(
    `SELECT toString(id) AS group_id, ${totals} FROM ${source.table("ad_group_stats")}
    WHERE ${dateRange} AND toString(campaign_id) = {campaignId:String} GROUP BY id`,
    { campaignId, start, end },
  );
  return rows.map((row) => ({
    adGroupId: String(row.group_id),
    ...metrics(row),
  }));
}
