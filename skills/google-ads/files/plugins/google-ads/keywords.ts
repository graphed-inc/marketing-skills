import type { WarehouseRow } from "@graphed/cloud-sdk";
import type { Keyword } from "./domain-shared.js";
import type { Settings } from "./settings-shared.js";
import type { SourceReader } from "./warehouse.js";

export async function listKeywords(
  source: SourceReader | null,
  config: Settings,
): Promise<Keyword[]> {
  const ids = [config.campaigns.testing, config.campaigns.winners].filter(
    Boolean,
  );
  if (
    !ids.length ||
    !source?.has("ad_group_criterion_history") ||
    !source.has("ad_group_history")
  )
    return [];
  const groups = source.table("ad_group_history");
  const [adGroup, campaign] = await Promise.all([
    source.read(
      `SELECT toString(g.campaign_id) AS campaign_id, toString(k.ad_group_id) AS group_id,
      g.name AS group_name, k.keyword_text AS term, upper(k.keyword_match_type) AS match_type,
      upper(k.status) AS status, k.negative AS negative
      FROM ${source.table("ad_group_criterion_history")} k INNER JOIN ${groups} g
      ON g.id = k.ad_group_id AND g._fivetran_active = 1
      WHERE k._fivetran_active = 1 AND toString(g.campaign_id) IN {ids:Array(String)}
      AND k.keyword_text != '' AND upper(ifNull(k.status, '')) != 'REMOVED'`,
      { ids },
    ),
    source.has("campaign_criterion_history")
      ? source.read(
          `SELECT toString(campaign_id) AS campaign_id,
      keyword_text AS term, upper(keyword_match_type) AS match_type, upper(status) AS status, negative
      FROM ${source.table("campaign_criterion_history")}
      WHERE _fivetran_active = 1 AND toString(campaign_id) IN {ids:Array(String)}
      AND keyword_text != '' AND negative = 1 AND upper(ifNull(status, '')) != 'REMOVED'`,
          { ids },
        )
      : [],
  ]);
  return [...adGroup, ...campaign].map((row: WarehouseRow) => ({
    campaign:
      String(row.campaign_id) === config.campaigns.testing
        ? "Testing"
        : "Winners",
    campaignId: String(row.campaign_id),
    term: String(row.term),
    matchType: String(row.match_type ?? "UNKNOWN"),
    status: String(row.status ?? "UNKNOWN"),
    adGroupId: String(row.group_id ?? ""),
    adGroupName: String(row.group_name ?? ""),
    negative: row.negative === true || Number(row.negative) === 1,
  }));
}
