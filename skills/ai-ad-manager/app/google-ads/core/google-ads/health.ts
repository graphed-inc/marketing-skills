import { getScoreboard, type ScoreboardRow } from "./scoreboard";
import type { ClientConfig } from "./types";
import { campaignId } from "./types";

export type CampaignHealth = {
  healthy: boolean;
  configured: boolean;
  impressionsRecent: number;
  impressionsBaseline: number;
  dropPct: number;
  pacingPct: number | null;
  reasons: string[];
  // Testing only. Starvation is NOT unhealthy (it must not freeze writes):
  // it means the keyword set is too thin to test, which only a human can fix
  // (the agent is not allowed to add seed keywords).
  starved?: boolean;
  starvation?: string | null;
};

function sumImpressions(
  rows: ScoreboardRow[],
  role: "testing" | "winners",
): number {
  return rows
    .filter((row) => row.campaign === role)
    .reduce((total, row) => total + row.impressions, 0);
}

function assess(
  client: ClientConfig,
  recent: ScoreboardRow[],
  baseline: ScoreboardRow[],
  role: "testing" | "winners",
): CampaignHealth {
  const cfg = client.safeguard;
  const impressionsRecent = sumImpressions(recent, role);
  const impressionsBaseline =
    sumImpressions(baseline, role) / Math.max(cfg.baseline_days, 1);
  const recentDaily = impressionsRecent / Math.max(cfg.recent_days, 1);
  const dropPct =
    impressionsBaseline > 0
      ? Math.max(0, 1 - recentDaily / impressionsBaseline)
      : 0;
  const reasons: string[] = [];
  if (
    impressionsBaseline >= cfg.min_baseline_impressions &&
    dropPct >= cfg.impressions_drop_pct
  ) {
    reasons.push(
      `impressions down ${(dropPct * 100).toFixed(0)}% vs ${cfg.baseline_days}d baseline`,
    );
  }
  const floor = cfg.starvation_floor_daily_impressions ?? 50;
  const resumed = client.agent.resumed_on;
  const warmingUp =
    !!resumed &&
    Date.now() - Date.parse(`${resumed}T00:00:00Z`) < cfg.baseline_days * 86_400_000;
  const starved = role === "testing" && !warmingUp && impressionsBaseline < floor;
  return {
    healthy: reasons.length === 0,
    configured: true,
    impressionsRecent: recentDaily,
    impressionsBaseline,
    dropPct,
    pacingPct: null,
    reasons,
    starved,
    starvation: starved
      ? `Testing averaged ${impressionsBaseline.toFixed(1)} impr/day over ${cfg.baseline_days}d (floor ${floor}) — the keyword set is too thin to test; a human needs to add keywords or free blocking negatives`
      : null,
  };
}

export async function getServingHealth(client: ClientConfig): Promise<{
  testing: CampaignHealth;
  winners: CampaignHealth;
}> {
  const recentDays = client.safeguard.recent_days;
  const baselineDays = client.safeguard.baseline_days;
  const board = await getScoreboard(
    client,
    [recentDays, baselineDays],
    "campaign",
  );
  const recent = board.rows.filter((row) => row.windowDays === recentDays);
  const baseline = board.rows.filter((row) => row.windowDays === baselineDays);

  const unconfigured: CampaignHealth = {
    healthy: true,
    configured: false,
    impressionsRecent: 0,
    impressionsBaseline: 0,
    dropPct: 0,
    pacingPct: null,
    reasons: [],
  };

  return {
    testing: campaignId(client, "testing")
      ? assess(client, recent, baseline, "testing")
      : unconfigured,
    winners: campaignId(client, "winners")
      ? assess(client, recent, baseline, "winners")
      : unconfigured,
  };
}
