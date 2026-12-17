import type { SearchTerm } from "./domain-shared.js";
import { normKey } from "./brand-guard.js";
import { asDateString } from "./dates.js";
import { dateRange, daysBefore, metrics, totals } from "./scoreboard.js";
import { campaignRole, type Settings } from "./settings-shared.js";
import type { SourceReader } from "./warehouse.js";

export async function listSearchTerms(
  source: SourceReader | null,
  config: Settings,
  input: {
    offset: number;
    limit: number;
    search?: string;
    campaign?: SearchTerm["campaign"];
    start?: string;
    end?: string;
  },
): Promise<SearchTerm[]> {
  if (!source?.has("search_term_keyword_stats")) return [];
  const table = source.table("search_term_keyword_stats");
  const end =
    input.end ??
    asDateString(
      (
        await source.read(
          `SELECT nullIf(max(toDate(date)), toDate(0)) AS max_d FROM ${table}`,
        )
      )[0]?.max_d,
    );
  if (!end) return [];
  const ids =
    input.campaign === "other"
      ? Object.values(config.campaigns).filter(Boolean)
      : input.campaign
        ? [config.campaigns[input.campaign]]
        : [];
  const scoped =
    input.campaign === "other"
      ? "AND toString(s.campaign_id) NOT IN {ids:Array(String)}"
      : input.campaign
        ? "AND toString(s.campaign_id) IN {ids:Array(String)}"
        : "";
  const hasGroups = source.has("ad_group_history");
  const join = hasGroups
    ? `LEFT ANY JOIN ${source.table("ad_group_history")} g ON g.id = s.ad_group_id AND g._fivetran_active = 1`
    : "";
  const rows = await source.read(
    `SELECT search_term AS term, toString(s.campaign_id) AS campaign_id,
    toString(s.ad_group_id) AS ad_group_id, ${hasGroups ? "any(g.name)" : "''"} AS group_name, ${totals}
    FROM (SELECT * FROM ${table} WHERE ${dateRange}) s ${join}
    WHERE ({search:String} = '' OR positionCaseInsensitiveUTF8(search_term, {search:String}) > 0) ${scoped}
    GROUP BY search_term, s.campaign_id, s.ad_group_id
    ORDER BY spend DESC, term, campaign_id, ad_group_id LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
    {
      start: input.start ?? daysBefore(end, config.thresholds.lookbackDays - 1),
      end,
      ids,
      search: input.search ?? "",
      limit: input.limit,
      offset: input.offset,
    },
  );
  return rows.map((row) => ({
    ...metrics(row),
    term: String(row.term ?? ""),
    campaignId: String(row.campaign_id),
    campaign: campaignRole(config, String(row.campaign_id)),
    adGroupId: row.ad_group_id ? String(row.ad_group_id) : null,
    adGroupName: row.group_name ? String(row.group_name) : null,
    classification: "unclassified",
  }));
}

/**
 * Testing's search terms with every ad group's figures added up, which is what
 * a campaign-wide change must be judged on. Spellings that differ only in case
 * or spacing are one term, as `normKey` has it. With `terms`, returns exactly
 * those; otherwise the 200 that spent the most.
 */
export async function listTermTotals(
  source: SourceReader | null,
  config: Settings,
  { start, end }: { start: string; end: string },
  terms?: string[],
): Promise<SearchTerm[]> {
  if (!source?.has("search_term_keyword_stats")) return [];
  if (terms && !terms.length) return [];
  const table = source.table("search_term_keyword_stats");
  const key =
    "trimBoth(replaceRegexpAll(lowerUTF8(s.search_term), '[[:space:]]+', ' '))";
  const rows = await source.read(
    `SELECT argMax(s.search_term, s.cost_micros) AS term,
    toString(s.campaign_id) AS campaign_id, ${totals}
    FROM (SELECT * FROM ${table} WHERE ${dateRange}) s
    WHERE toString(s.campaign_id) = {campaign:String}
    ${terms ? `AND ${key} IN {terms:Array(String)}` : ""}
    GROUP BY ${key}, s.campaign_id
    ORDER BY spend DESC, term ${terms ? "" : "LIMIT {limit:UInt32}"}`,
    {
      start,
      end,
      campaign: config.campaigns.testing,
      ...(terms ? { terms: [...new Set(terms.map(normKey))] } : { limit: 200 }),
    },
  );
  return rows.map((row) => ({
    ...metrics(row),
    term: String(row.term ?? ""),
    campaignId: String(row.campaign_id),
    campaign: campaignRole(config, String(row.campaign_id)),
    adGroupId: null,
    adGroupName: null,
    classification: "unclassified",
  }));
}
