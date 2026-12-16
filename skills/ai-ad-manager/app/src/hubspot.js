"use strict";

// HubSpot pipeline/revenue attribution. Field names, schema and channel values
// come from clients/sources.json (`hubspot`), so any HubSpot portal works:
//
//   - "first": a deal counts for a channel when `first_source_field` equals the
//     channel's value (e.g. HubSpot's original source PAID_SOCIAL / PAID_SEARCH)
//     → clean, non-overlapping attribution.
//   - "any": also when `source_field` (a semicolon-joined multi-touch list such as
//     "Google Ads;Meta Ads") contains the value as an exact token. Influenced
//     numbers: a deal can count under BOTH channels, so totals are not additive.
//
// Each headline metric uses its own date column:
//   - Pipeline created  -> property_createdate
//   - Qualified pipeline -> `qualified_date_field` (qualified = field is set)
//   - Revenue / win rate -> property_closedate (won via property_hs_is_closed_won)
// Deleted deals are excluded (the HubSpot dashboard doesn't count them either).

const { query } = require("./warehouse");
const sources = require("./sources");

const HUBSPOT = sources.HUBSPOT;
const HS = sources.hubspot;
const QUAL = HS.qualifiedDateField;
const col = (alias, field) => (field ? `toString(${alias}${field})` : "NULL");

// HubSpot portal id — read once from the warehouse, for deep links to a deal.
let PORTAL_ID = null;
async function portalId() {
  if (PORTAL_ID || !HUBSPOT) return PORTAL_ID;
  try {
    const { results } = await query(`SELECT toString(any(portal_id)) AS p FROM ${HUBSPOT}.deal`);
    PORTAL_ID = (results[0] || {}).p || null;
  } catch {
    /* no portal_id column: deals are listed without deep links */
  }
  return PORTAL_ID;
}
const dealUrl = (dealId) =>
  PORTAL_ID ? `https://app.hubspot.com/contacts/${PORTAL_ID}/record/0-3/${dealId}` : null;

// Dashboard channel key -> exact source value. Quotes stripped: the value is
// inlined into SQL (it comes from the config file, never from a request).
const CHANNEL_DETAIL = Object.fromEntries(
  Object.entries(HS.channelValues).map(([k, v]) => [k, String(v).replace(/['\\]/g, "")])
);
// Dashboard channel key -> attribution mode (see header).
const CHANNEL_MODE = Object.fromEntries(Object.keys(CHANNEL_DETAIL).map((k) => [k, HS.mode]));

// The deal predicate for a channel. `alias` is the deal table alias ("d." or "").
function channelPredicate(channelKey, alias = "") {
  const detail1 = CHANNEL_DETAIL[channelKey];
  const live = `${alias}is_deleted = false`;
  const first = `toString(${alias}${HS.firstSourceField}) = '${detail1}'`;
  if (CHANNEL_MODE[channelKey] !== "any" || !HS.sourceField) return `${live} AND ${first}`;
  const tokens = `arrayMap(x -> trimBoth(x), splitByChar(';', coalesce(toString(${alias}${HS.sourceField}), '')))`;
  return `${live} AND (${first} OR has(${tokens}, '${detail1}'))`;
}

// A date predicate for a given column + range. Ranges match the rest of the app.
function rangeExpr(colName, range) {
  if (range === "ytd") return `${colName} >= toStartOfYear(now())`;
  const days = range === "90d" ? 90 : 30;
  return `${colName} >= now() - INTERVAL ${days} DAY`;
}

const qualifiedExpr = (alias, range) =>
  QUAL ? `${alias}${QUAL} IS NOT NULL AND ${rangeExpr(`${alias}${QUAL}`, range)}` : "false";

// ROI metrics for one channel/range, over the channel's attribution mode.
async function roiForChannel(channelKey, range) {
  const detail1 = CHANNEL_DETAIL[channelKey];
  if (!detail1 || !HUBSPOT || !HS.firstSourceField) return null;
  const create = rangeExpr("property_createdate", range);
  const qual = qualifiedExpr("", range);
  const close = rangeExpr("property_closedate", range);

  const sql = `
    SELECT
      round(sumIf(property_amount, ${create}), 0)                 AS pipeline,
      countIf(${create})                                           AS pipeline_deals,
      round(sumIf(property_amount, ${qual}), 0)                    AS qualified_pipeline,
      countIf(${qual})                                             AS qualified_deals,
      round(sumIf(property_amount, property_hs_is_closed_won AND ${close}), 0) AS revenue,
      countIf(property_hs_is_closed_won AND ${close})              AS won_deals,
      countIf(property_hs_is_closed_lost AND ${close})             AS lost_deals
    FROM ${HUBSPOT}.deal
    WHERE ${channelPredicate(channelKey)}`;

  const { results } = await query(sql);
  const r = results[0] || {};
  const won = Number(r.won_deals) || 0;
  const lost = Number(r.lost_deals) || 0;
  return {
    channelDetail: detail1,
    mode: CHANNEL_MODE[channelKey],
    pipeline: Number(r.pipeline) || 0,
    pipelineDeals: Number(r.pipeline_deals) || 0,
    qualifiedPipeline: Number(r.qualified_pipeline) || 0,
    qualifiedDeals: Number(r.qualified_deals) || 0,
    revenue: Number(r.revenue) || 0,
    wonDeals: won,
    lostDeals: lost,
    winRate: won + lost > 0 ? won / (won + lost) : null,
  };
}

// Deals attributed to this channel that land in ANY of the ROI tiles for the
// timeframe — each judged on that tile's own date column. Per-row flags say which
// tile(s) a deal counts toward; the UI totals by flag so the table footer
// reconciles with the tiles.
async function dealsForChannel(channelKey, range) {
  const detail1 = CHANNEL_DETAIL[channelKey];
  if (!detail1 || !HUBSPOT || !HS.firstSourceField) return [];
  await portalId();
  const created = rangeExpr("d.property_createdate", range);
  const qualified = qualifiedExpr("d.", range);
  const closed = rangeExpr("d.property_closedate", range);
  const won = `d.property_hs_is_closed_won AND ${closed}`;
  const lost = `d.property_hs_is_closed_lost AND ${closed}`;
  // Most recent in-range event (create / qualify / close) — newest activity first.
  const epoch = "toDateTime64(0, 6)";
  const qualDate = QUAL ? `d.${QUAL}` : epoch;
  const lastEvent = `greatest(
      if(${created}, d.property_createdate, ${epoch}),
      if(${qualified}, ${qualDate}, ${epoch}),
      if((${won}) OR (${lost}), d.property_closedate, ${epoch}))`;
  const D = HS.display;
  const sql = `
    SELECT
      d.deal_id                              AS deal_id,
      d.property_dealname                    AS name,
      round(d.property_amount, 0)            AS amount,
      s.label                                AS stage,
      trim(concat(coalesce(o.first_name,''),' ',coalesce(o.last_name,''))) AS owner,
      ${col("d.", D.sourceDetail1)}          AS lead_source_detail_1,
      ${col("d.", D.firstSourceDetail1)}     AS first_lead_source_detail_1,
      ${col("d.", D.sourceDetail2)}          AS lead_source_detail_2,
      ${col("d.", D.firstSourceDetail2)}     AS first_lead_source_detail_2,
      ${col("d.", D.utmContent)}             AS utm_content,
      ${created}                             AS in_created,
      ${qualified}                           AS in_qualified,
      ${won}                                 AS in_won,
      ${lost}                                AS in_lost
    FROM ${HUBSPOT}.deal d
    LEFT JOIN ${HUBSPOT}.deal_pipeline_stage s ON s.stage_id = d.deal_pipeline_stage_id
    LEFT JOIN ${HUBSPOT}.owner o ON o.owner_id = d.owner_id
    WHERE ${channelPredicate(channelKey, "d.")}
      AND ((${created}) OR (${qualified}) OR (${won}) OR (${lost}))
    ORDER BY ${lastEvent} DESC
    LIMIT 2000`;
  const { results } = await query(sql);
  const flag = (v) => v === true || v === 1 || v === "1" || v === "true";
  return results.map((r) => ({
    dealId: r.deal_id,
    url: dealUrl(r.deal_id),
    name: r.name,
    amount: Number(r.amount) || 0,
    stage: r.stage || null,
    owner: (r.owner || "").trim() || null,
    leadSourceDetail1: r.lead_source_detail_1 || null,
    firstLeadSourceDetail1: r.first_lead_source_detail_1 || null,
    leadSourceDetail2: r.lead_source_detail_2 || null,
    firstLeadSourceDetail2: r.first_lead_source_detail_2 || null,
    utmContent: r.utm_content || null,
    inCreated: flag(r.in_created),
    inQualified: flag(r.in_qualified),
    inWon: flag(r.in_won),
    inLost: flag(r.in_lost),
  }));
}

module.exports = { roiForChannel, dealsForChannel, CHANNEL_DETAIL, CHANNEL_MODE, portalId, dealUrl };
