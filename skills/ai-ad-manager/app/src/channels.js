"use strict";

// Per-channel warehouse query builders. Each channel exposes an `overview(where)`
// returning a normalized, DISPLAY-GENERIC shape the dashboard renders uniformly:
//   {
//     metrics: [{key,label,fmt}],           // the top tiles AND the selectable
//                                            //   chart series (click a tile → chart)
//     totals:  { <metricKey>: number },      // one value per metric key
//     byDay:   [{ day, <metricKey>: number }],// daily series for every metric key
//     topCampaigns: [...],                    // rows
//     campaignColumns: [{key,label,fmt}],     // how to render the campaign table
//   }
// fmt ∈ 'usd' | 'int' | 'ratio' | 'text'. Keeping display metadata in the payload
// lets one front-end component render Meta and Google identically.

const { query } = require("./warehouse");
const meta = require("./meta");
const { THANKYOU_ACTION, THANKYOU_IN } = require("./conversions");

const sources = require("./sources");
const META = sources.META; // clients/sources.json warehouse.meta
// Optional archive: when a Meta source is reconnected, the new schema's history
// may start later than the old one's. If the retired schema still answers
// queries, set it as the archive (clients/sources.json) and days before
// META_SINCE are read from it. If the archive schema ever disappears, reports fall back to the
// live source alone (and the range simply starts at META_SINCE again).
const META_ARCHIVE = sources.META_ARCHIVE; // optional older Meta source (null = none)
const META_SINCE = sources.META_SINCE; // first day in META when an archive is set
const GOOGLE = sources.GOOGLE; // clients/sources.json warehouse.google_ads

// Meta's /thankyou (demo-submit) conversion — ONE custom conversion, defined in
// conversions.js. This metric used to sum two action types on the assumption they
// were "current + legacy"; they are in fact duplicate rules on the same pixel and
// the same page, so every demo was counted twice. See conversions.js.

// Allowlisted date ranges -> a safe SQL WHERE fragment. These are not
// user-supplied free text, so inlining the fragment is safe (no injection).
const RANGES = {
  "30d": "date >= today() - 30",
  "90d": "date >= today() - 90",
  ytd: "date >= toStartOfYear(today())",
};

// Merge multiple [{day, ...}] series into one row per day keyed by metric.
function mergeByDay(seriesList) {
  const byDay = new Map();
  for (const { rows, keys } of seriesList) {
    for (const r of rows) {
      const row = byDay.get(r.day) || { day: r.day };
      for (const k of keys) row[k] = Number(r[k]) || 0;
      byDay.set(r.day, row);
    }
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

// --- Meta Ads ---------------------------------------------------------------
// Top tiles: Spend · Reach · Avg frequency · Thank-you conversions.
// DATA NOTES: campaign_id is 0/null in basic_all_levels → aggregate by
// campaign_name. reach is summed across days (a daily-reach sum over-counts
// unique people vs a true de-duplicated period reach — directional, labelled in
// the UI). Avg frequency = total impressions / total reach (kept internally
// consistent). Thank-you conversions come from the actions table.
const META_METRICS = [
  { key: "spend", label: "Spend", fmt: "usd" },
  { key: "reach", label: "Reach", fmt: "int" },
  { key: "freq", label: "Avg frequency", fmt: "ratio" },
  { key: "thankyou", label: "Thank-you conversions", fmt: "int" },
];
const META_CAMPAIGN_COLS = [
  { key: "campaign_name", label: "Campaign", fmt: "text" },
  { key: "spend", label: "Spend", fmt: "usd" },
  { key: "impressions", label: "Impressions", fmt: "int" },
  { key: "clicks", label: "Link clicks", fmt: "int" },
  { key: "reach", label: "Reach", fmt: "int" },
];

// --- Live fill for a stale warehouse ------------------------------------------
// The Graphed Meta source can stop syncing while still reporting "ready" (other
// sources syncing fine), which freezes every Meta number on the dashboard. When the
// warehouse is missing yesterday, the days from its last date onward come from the
// Graph API instead. The last warehouse day is re-fetched too: it is usually partial.
//
// OFF BY DEFAULT: pulling reporting data from the Graph API burns the account's
// rate limit and risks a Meta account shutdown. A stale warehouse just shows the
// notice and stops at the last synced day. Turn the fill on only with the account
// owner's OK: set META_LIVE_FILL=true, then unset it.
const LIVE_FILL = process.env.META_LIVE_FILL === "true";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const LIVE_TTL_MS = 10 * 60 * 1000; // Meta code 17 (rate limit) has bitten this account
const liveCache = new Map();

async function cachedInsights(args) {
  const key = JSON.stringify(args);
  const hit = liveCache.get(key);
  if (hit && Date.now() - hit.at < LIVE_TTL_MS) return hit.rows;
  const rows = await meta.insightsDaily(args);
  liveCache.set(key, { at: Date.now(), rows });
  return rows;
}

// The range's first day is evaluated with the same WHERE fragment over a generated
// calendar, so it can never disagree with the warehouse queries.
async function metaFreshness(where) {
  const r = await query(
    `SELECT (SELECT toString(max(date)) FROM ${META}.basic_all_levels) AS last,
            toString(today() - 1) AS yesterday,
            toString(today()) AS today,
            (SELECT toString(min(date)) FROM (SELECT today() - number AS date FROM numbers(1000))
              WHERE ${where}) AS start`
  );
  const { last, yesterday, today, start } = r.results[0] || {};
  const lastDay = DAY_RE.test(last || "") ? last : null;
  const stale = !lastDay || lastDay < yesterday;
  let since = null;
  if (stale && LIVE_FILL && meta.configured() && DAY_RE.test(start || "") && DAY_RE.test(today || "")) {
    since = lastDay && lastDay > start ? lastDay : start;
  }
  return { warehouseThrough: lastDay, stale, since, until: today, start };
}

// Is the archive schema still queryable? Probed at most once an hour.
const ARCHIVE_TTL_MS = 60 * 60 * 1000;
let archiveProbe = { at: 0, ok: false };
async function archiveAvailable() {
  if (Date.now() - archiveProbe.at < ARCHIVE_TTL_MS) return archiveProbe.ok;
  let ok = false;
  try {
    await query(`SELECT 1 FROM ${META_ARCHIVE}.basic_all_levels LIMIT 1`);
    ok = true;
  } catch (e) {
    console.warn(`Meta archive ${META_ARCHIVE} unavailable: ${e.message}`);
  }
  archiveProbe = { at: Date.now(), ok };
  return ok;
}

// A FROM target for a Meta table: the live source, plus the archive's days before
// META_SINCE when the range reaches that far back. Only the listed columns are
// selected, so the two schemas never need identical column order.
function metaTable(table, cols, useArchive) {
  if (!useArchive) return `${META}.${table}`;
  const c = cols.join(", ");
  return `(SELECT ${c} FROM ${META}.${table}
           UNION ALL
           SELECT ${c} FROM ${META_ARCHIVE}.${table} WHERE date < '${META_SINCE}')`;
}

const actionValue = (row, type) =>
  Number(((row.actions || []).find((a) => a.action_type === type) || {}).value) || 0;

async function metaOverview(where) {
  const fresh = await metaFreshness(where);
  // When live-filling, the warehouse only answers for the days before `since`.
  const w = fresh.since ? `${where} AND date < '${fresh.since}'` : where;
  const wantArchive = !!(META_ARCHIVE && META_SINCE) && DAY_RE.test(fresh.start || "") && fresh.start < META_SINCE;
  const useArchive = wantArchive && (await archiveAvailable());
  const LEVELS = metaTable(
    "basic_all_levels",
    ["date", "spend", "impressions", "reach", "inline_link_clicks", "campaign_name"],
    useArchive
  );
  const ACTIONS = metaTable("basic_all_levels_actions", ["date", "action_type", "value"], useArchive);

  const [totals, spendByDay, tyTotal, tyByDay, campaigns, live] = await Promise.all([
    query(
      `SELECT round(sum(spend), 2) AS spend, sum(impressions) AS impressions, sum(reach) AS reach
       FROM ${LEVELS} WHERE ${w}`
    ),
    query(
      // Alias must NOT be `date` — ClickHouse would resolve the WHERE `date` to
      // the aliased String and fail type-checking. Alias as `day`.
      `SELECT toString(date) AS day, round(sum(spend), 2) AS spend,
              sum(impressions) AS impressions, sum(reach) AS reach
       FROM ${LEVELS} WHERE ${w}
       GROUP BY date ORDER BY date`
    ),
    query(
      `SELECT round(sum(value), 0) AS thankyou
       FROM ${ACTIONS}
       WHERE ${w} AND action_type IN (${THANKYOU_IN})`
    ),
    query(
      `SELECT toString(date) AS day, round(sum(value), 0) AS thankyou
       FROM ${ACTIONS}
       WHERE ${w} AND action_type IN (${THANKYOU_IN})
       GROUP BY date ORDER BY date`
    ),
    query(
      `SELECT campaign_name,
              round(sum(spend), 2)    AS spend,
              sum(impressions)        AS impressions,
              sum(inline_link_clicks) AS clicks,
              sum(reach)              AS reach
       FROM ${LEVELS} WHERE ${w}
       GROUP BY campaign_name ORDER BY spend DESC`
    ),
    fresh.since
      ? Promise.all([
          cachedInsights({ since: fresh.since, until: fresh.until, level: "account" }),
          cachedInsights({ since: fresh.since, until: fresh.until, level: "campaign" }),
        ]).catch((e) => ({ error: e.message }))
      : null,
  ]);

  // Fold the live days into the warehouse result sets, so everything below reads
  // one series. A failed live call degrades to warehouse-only, flagged in freshness.
  const liveOk = Array.isArray(live);
  if (liveOk) {
    const [days, camps] = live;
    const t0 = totals.results[0] || (totals.results[0] = { spend: 0, impressions: 0, reach: 0 });
    let ty = 0;
    for (const d of days) {
      const row = {
        day: d.date_start,
        spend: Number(d.spend) || 0,
        impressions: Number(d.impressions) || 0,
        reach: Number(d.reach) || 0,
      };
      const thankyou = actionValue(d, THANKYOU_ACTION);
      spendByDay.results.push(row);
      tyByDay.results.push({ day: d.date_start, thankyou });
      t0.spend = Math.round(((Number(t0.spend) || 0) + row.spend) * 100) / 100;
      t0.impressions = (Number(t0.impressions) || 0) + row.impressions;
      t0.reach = (Number(t0.reach) || 0) + row.reach;
      ty += thankyou;
    }
    const ty0 = tyTotal.results[0] || (tyTotal.results[0] = { thankyou: 0 });
    ty0.thankyou = (Number(ty0.thankyou) || 0) + ty;

    const byName = new Map(campaigns.results.map((c) => [c.campaign_name, c]));
    for (const c of camps) {
      const row = byName.get(c.campaign_name) ||
        { campaign_name: c.campaign_name, spend: 0, impressions: 0, clicks: 0, reach: 0 };
      row.spend = Math.round(((Number(row.spend) || 0) + (Number(c.spend) || 0)) * 100) / 100;
      row.impressions = (Number(row.impressions) || 0) + (Number(c.impressions) || 0);
      row.clicks = (Number(row.clicks) || 0) + (Number(c.inline_link_clicks) || 0);
      row.reach = (Number(row.reach) || 0) + (Number(c.reach) || 0);
      byName.set(c.campaign_name, row);
    }
    campaigns.results = [...byName.values()];
  }
  campaigns.results = campaigns.results
    .sort((a, b) => (Number(b.spend) || 0) - (Number(a.spend) || 0))
    .slice(0, 25);

  const t = totals.results[0] || { spend: 0, impressions: 0, reach: 0 };
  const impressions = Number(t.impressions) || 0;
  const reach = Number(t.reach) || 0;
  const byDay = mergeByDay([
    { rows: spendByDay.results, keys: ["spend", "impressions", "reach"] },
    { rows: tyByDay.results, keys: ["thankyou"] },
  ]).map((r) => ({
    day: r.day,
    spend: r.spend || 0,
    reach: r.reach || 0,
    thankyou: r.thankyou || 0,
    // Per-day frequency = impressions / reach for that day.
    freq: r.reach ? Math.round((r.impressions / r.reach) * 100) / 100 : 0,
  }));

  return {
    metrics: META_METRICS,
    totals: {
      spend: Number(t.spend) || 0,
      reach,
      freq: reach ? Math.round((impressions / reach) * 100) / 100 : 0,
      thankyou: Number((tyTotal.results[0] || {}).thankyou) || 0,
    },
    byDay,
    topCampaigns: campaigns.results,
    campaignColumns: META_CAMPAIGN_COLS,
    freshness: {
      warehouseThrough: fresh.warehouseThrough,
      stale: fresh.stale,
      liveFrom: liveOk ? fresh.since : null,
      liveError: live && !liveOk ? live.error : null,
      liveFillEnabled: LIVE_FILL,
      archiveThrough: useArchive ? META_SINCE : null,
      archiveMissing: wantArchive && !useArchive,
    },
  };
}

// --- Google Ads -------------------------------------------------------------
// Spend = cost_micros / 1e6. Campaign names live in campaign_history (history
// table → latest name per id via argMax). Google reports conversions.
const GOOGLE_METRICS = [
  { key: "spend", label: "Spend", fmt: "usd" },
  { key: "impressions", label: "Impressions", fmt: "int" },
  { key: "clicks", label: "Clicks", fmt: "int" },
  { key: "conversions", label: "Conversions", fmt: "int" },
];
const GOOGLE_CAMPAIGN_COLS = [
  { key: "campaign_name", label: "Campaign", fmt: "text" },
  { key: "spend", label: "Spend", fmt: "usd" },
  { key: "impressions", label: "Impressions", fmt: "int" },
  { key: "clicks", label: "Clicks", fmt: "int" },
  { key: "conversions", label: "Conversions", fmt: "int" },
];

async function googleOverview(where) {
  const names = `(
    SELECT id, argMax(name, updated_at) AS campaign_name
    FROM ${GOOGLE}.campaign_history GROUP BY id
  )`;
  const [totals, byDayQ, campaigns] = await Promise.all([
    query(
      `SELECT round(sum(cost_micros) / 1e6, 2) AS spend,
              sum(impressions) AS impressions, sum(clicks) AS clicks,
              round(sum(conversions), 1) AS conversions
       FROM ${GOOGLE}.campaign_stats WHERE ${where}`
    ),
    query(
      `SELECT toString(date) AS day, round(sum(cost_micros) / 1e6, 2) AS spend,
              sum(impressions) AS impressions, sum(clicks) AS clicks,
              round(sum(conversions), 1) AS conversions
       FROM ${GOOGLE}.campaign_stats WHERE ${where}
       GROUP BY date ORDER BY date`
    ),
    query(
      `SELECT n.campaign_name                    AS campaign_name,
              round(sum(s.cost_micros) / 1e6, 2) AS spend,
              sum(s.impressions)                 AS impressions,
              sum(s.clicks)                      AS clicks,
              round(sum(s.conversions), 1)       AS conversions
       FROM ${GOOGLE}.campaign_stats s
       LEFT JOIN ${names} n ON n.id = s.id
       WHERE s.${where}
       GROUP BY n.campaign_name ORDER BY spend DESC LIMIT 25`
    ),
  ]);
  const t = totals.results[0] || { spend: 0, impressions: 0, clicks: 0, conversions: 0 };
  return {
    metrics: GOOGLE_METRICS,
    totals: {
      spend: Number(t.spend) || 0,
      impressions: Number(t.impressions) || 0,
      clicks: Number(t.clicks) || 0,
      conversions: Number(t.conversions) || 0,
    },
    byDay: byDayQ.results.map((r) => ({
      day: r.day,
      spend: Number(r.spend) || 0,
      impressions: Number(r.impressions) || 0,
      clicks: Number(r.clicks) || 0,
      conversions: Number(r.conversions) || 0,
    })),
    topCampaigns: campaigns.results,
    campaignColumns: GOOGLE_CAMPAIGN_COLS,
  };
}

const CHANNELS = {
  meta: { label: "Meta Ads", overview: metaOverview },
  google: { label: "Google Ads", overview: googleOverview },
};

module.exports = { CHANNELS, RANGES };
