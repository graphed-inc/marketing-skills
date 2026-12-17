import type { WarehouseRow } from "@graphed/cloud-sdk";
import type { Campaign, Metrics, Overview } from "./domain-shared.js";
import { asDateString, computeWarehouseLagHours, num } from "./dates.js";
import { campaignRole, type Settings } from "./settings-shared.js";
import type { SourceReader } from "./warehouse.js";

export const totals =
  "sum(cost_micros)/1e6 AS spend, sum(clicks) AS clicks, sum(impressions) AS impressions, sum(conversions) AS conversions";
export function metrics(row: WarehouseRow): Metrics {
  const spend = num(row.spend);
  const conversions = num(row.conversions);
  return {
    spend,
    conversions,
    clicks: num(row.clicks),
    impressions: num(row.impressions),
    cpa: conversions > 0 ? spend / conversions : null,
  };
}
export function daysBefore(day: string, count: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - count);
  return date.toISOString().slice(0, 10);
}
export const dateRange =
  "toDate(date) BETWEEN toDate({start:String}) AND toDate({end:String})";
const emptyOverview: Overview = {
  scoreboard: [],
  trend: [],
  health: [],
  lagHours: null,
  start: null,
  end: null,
};

export async function getScoreboard(
  source: SourceReader | null,
  config: Settings,
): Promise<Overview> {
  if (!source?.has("campaign_stats")) return emptyOverview;
  const stats = source.table("campaign_stats");
  const syncColumn = source.has("campaign_stats", "_fivetran_synced")
    ? ", max(_fivetran_synced) AS last_synced"
    : "";
  const [latest] = await source.read(
    `SELECT nullIf(max(toDate(date)), toDate(0)) AS max_d${syncColumn} FROM ${stats}`,
  );
  const end = asDateString(latest?.max_d);
  if (!end) return emptyOverview;
  const start = daysBefore(end, config.thresholds.lookbackDays - 1);
  const statsStart = daysBefore(
    end,
    Math.max(config.thresholds.lookbackDays, 60) - 1,
  );
  const [rows, names] = await Promise.all([
    source.read(
      `SELECT toString(id) AS campaign_id, toString(toDate(date)) AS day, ${totals}
      FROM ${stats} WHERE ${dateRange} GROUP BY id, day ORDER BY day, id`,
      { start: statsStart, end },
    ),
    source.has("campaign_history")
      ? source.read(
          `SELECT toString(id) AS campaign_id, name FROM ${source.table("campaign_history")} WHERE _fivetran_active = 1`,
        )
      : [],
  ]);
  const namesById = new Map(
    names.map((row) => [String(row.campaign_id), String(row.name)]),
  );
  const boards = new Map<string, Campaign>();
  const trend = new Map<string, Overview["trend"][number]>();
  const impressions = new Map<string, { recent: number; baseline: number }>();
  const recentStart = daysBefore(end, 2);
  const baselineStart = daysBefore(end, 9);
  for (const row of rows) {
    const day = asDateString(row.day);
    if (!day) continue;
    const id = String(row.campaign_id);
    const campaign = campaignRole(config, id);
    const value = metrics(row);
    const name = namesById.get(id) ?? id;
    if (day >= start) {
      const board = boards.get(id) ?? {
        campaignId: id,
        name,
        campaign,
        ...metrics({}),
      };
      board.spend += value.spend;
      board.clicks += value.clicks;
      board.impressions += value.impressions;
      board.conversions += value.conversions;
      board.cpa =
        board.conversions > 0 ? board.spend / board.conversions : null;
      boards.set(id, board);
    }
    const point = trend.get(day) ?? { day, spend: 0, conversions: 0 };
    point.spend += value.spend;
    point.conversions += value.conversions;
    trend.set(day, point);
    const serving = impressions.get(id) ?? { recent: 0, baseline: 0 };
    if (day >= recentStart) serving.recent += value.impressions / 3;
    else if (day >= baselineStart) serving.baseline += value.impressions / 7;
    impressions.set(id, serving);
  }
  const ids = new Set([
    ...Object.values(config.campaigns).filter(Boolean),
    ...boards.keys(),
  ]);
  const health = [...ids].map((campaignId): Overview["health"][number] => {
    const serving = impressions.get(campaignId);
    const { recent, baseline } = serving ?? { recent: 0, baseline: 0 };
    return {
      campaignId,
      name: namesById.get(campaignId) ?? campaignId,
      recent,
      baseline,
      status: !serving
        ? "no data"
        : baseline >= 50 && recent <= baseline * 0.5
          ? "watch"
          : "healthy",
    };
  });
  return {
    scoreboard: [...boards.values()].sort((a, b) => b.spend - a.spend),
    trend: [...trend.values()],
    health,
    start,
    end,
    lagHours: computeWarehouseLagHours({
      asOfDate: end,
      lastSynced: latest?.last_synced,
    }),
  };
}
