"use strict";

// Core-campaign automations for Google Ads.
//
// Covers the account's big, established campaigns (PMax, non-brand Search,
// competitors, brand, Demand Gen video, …: the `campaigns` map in the config) —
// NOT the agent's Testers/Winners pair (that is the Mastra agent in google-ads/). Config lives in
// clients/google-ads/core_automation.json.
//
// Three outputs, one daily cloud job (src/job_gcore.js):
//   1. ALERTS (read-only)       expensive clicks, non-Search spend in a Search
//                               campaign, settings changes, conversions gone
//                               quiet, spend spikes, disapproved ads, broken
//                               landing pages.
//   2. NEGATIVE PROPOSALS       wasted search terms, queued as `pending`. Nothing
//                               is written to Google until a person approves —
//                               the daily digest carries a one-click link.
//   3. WEEKLY RECOMMENDATIONS   Mondays. Recommend-only, never applied.
//
// Why these rules: established accounts commonly go weeks without new negatives
// while broad match / AI Max matches tens of thousands of distinct terms, and a
// Display or Search Partners leak in a Search campaign can run for months — a
// daily non-Search-spend alert catches it on day 1.
//
// Auto pauses and bid limits are deliberately left out: they were judged not
// useful. Don't add them back without asking the account owner.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const warehouse = require("./warehouse");

const CONFIG_PATH = path.join(__dirname, "..", "clients", "google-ads", "core_automation.json");
const AGENT_CONFIG_PATH = path.join(__dirname, "..", "clients", "google-ads", "client.config.json");

function config() {
  const c = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  let agent = {};
  try { agent = JSON.parse(fs.readFileSync(AGENT_CONFIG_PATH, "utf8")); } catch { /* optional */ }
  // One competitor/brand list for the whole account — the Testers agent's.
  c.competitorNames = (agent.promotion && agent.promotion.competitor_names) || [];
  c.brandTerms = (agent.promotion && agent.promotion.brand_terms) || [];
  c.campaignIds = Object.keys(c.campaigns).filter((id) => /^\d+$/.test(id));
  return c;
}

// --- small helpers -------------------------------------------------------------
const S = (c) => c.schema; // google ads schema
const idList = (ids) => ids.filter((id) => /^\d+$/.test(String(id))).join(",");
const num = (v) => Number(v) || 0;
const r0 = (n) => Math.round(num(n));

async function q(sql) {
  const res = await warehouse.query(sql);
  return res.results || [];
}

// Dates are computed in America/New_York (the account's time zone by default).
// The warehouse's main sync lands ~midnight ET, so at 9am ET "yesterday" is
// close to complete; rules that need a COMPLETE day use D-2 as their end.
function dayET(offset = 0) {
  const now = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now); // YYYY-MM-DD
}

const norm = (t) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim();
const words = (t) => norm(t).split(" ").filter(Boolean);
// Crude stemmer, only for "is this a close variant of our own keyword":
// booking/book → book, delivery/deliver → deliv.
const stem = (w) => { const b = w.replace(/(ations?|ings?|ers?|ed|es|s|e)$/, ""); return (b.length >= 3 ? b : w).slice(0, 5); };
const STOP = new Set(["for", "the", "a", "an", "of", "in", "on", "to", "and", "with", "my", "your", "vs"]);
const stems = (t) => words(t).filter((w) => !STOP.has(w)).map(stem);
const wordRe = (w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`);

// Does an existing negative already block this term?
// EXACT: identical. PHRASE: the phrase appears in order as whole words.
// BROAD: every word of the negative appears somewhere in the term.
function covered(term, negs) {
  const t = norm(term);
  const tw = words(t);
  const padded = ` ${t} `;
  for (const n of negs) {
    const nt = norm(n.text);
    if (!nt) continue;
    if (n.match === "EXACT" && t === nt) return true;
    if (n.match === "PHRASE" && padded.includes(` ${nt} `)) return true;
    if (n.match === "BROAD" && words(nt).every((w) => tw.includes(w))) return true;
  }
  return false;
}

// Keyword text Google accepts for a negative: ≤ 80 chars, ≤ 10 words, and none
// of the characters it rejects in keyword text.
function validKeywordText(t) {
  return t.length > 0 && t.length <= 80 && words(t).length <= 10 && !/[!@%^()={};~`<>?\\|,]/.test(t);
}

// ===========================================================================
// Campaign metadata (current name / channel / bidding / geo mode)
// ===========================================================================
async function campaignMeta(c) {
  const ids = idList(c.campaignIds);
  const rows = await q(`
    SELECT id, argMax(name, updated_at) AS nm, argMax(status, updated_at) AS st,
           argMax(advertising_channel_type, updated_at) AS ch
    FROM ${S(c)}.campaign_history WHERE id IN (${ids}) GROUP BY id`);
  const bid = await q(`
    SELECT campaign_id, argMax(type, updated_at) AS bt, argMax(target_cpa_micros, updated_at) AS tcpa,
           argMax(target_roas, updated_at) AS troas, argMax(cpc_bid_ceiling_micros, updated_at) AS ceil
    FROM ${S(c)}.campaign_bidding_strategy_history WHERE campaign_id IN (${ids}) GROUP BY campaign_id`);
  const geo = await q(`
    SELECT campaign_id, argMax(positive_geo_target_type, updated_at) AS pos
    FROM ${S(c)}.campaign_geo_target_type_setting_history WHERE campaign_id IN (${ids}) GROUP BY campaign_id`);
  const out = {};
  for (const id of c.campaignIds) {
    const r = rows.find((x) => String(x.id) === id) || {};
    const b = bid.find((x) => String(x.campaign_id) === id) || {};
    const g = geo.find((x) => String(x.campaign_id) === id) || {};
    out[id] = {
      id,
      label: c.campaigns[id].label,
      name: r.nm || c.campaigns[id].label,
      status: r.st || null,
      channel: r.ch || null,
      bidding: b.bt || null,
      tcpa: b.tcpa ? num(b.tcpa) / 1e6 : null,
      troas: b.troas || null,
      ceiling: b.ceil ? num(b.ceil) / 1e6 : null,
      geo: g.pos || null,
      ...c.campaigns[id],
    };
  }
  return out;
}

// ===========================================================================
// 1. ALERTS
// ===========================================================================

// Clicks that cost more than the threshold yesterday. Search-term-day grain, so
// "cpc" is that term's average for the day — a single $400 click shows as $400.
async function alertExpensiveClicks(c, meta) {
  const d1 = dayET(-1);
  const rows = await q(`
    SELECT campaign_id, search_term, sum(cost_micros)/1e6 AS sp, sum(clicks) AS cl, sum(conversions) AS cv
    FROM ${S(c)}.search_term_stats
    WHERE campaign_id IN (${idList(c.campaignIds)}) AND date = '${d1}' AND clicks > 0
    GROUP BY campaign_id, search_term
    HAVING sp / cl >= ${num(c.alerts.expensive_click_cpc)}
    ORDER BY sp DESC LIMIT 15`);
  return rows.map((r) => ({
    type: "expensive_click",
    severity: "warn",
    campaignId: String(r.campaign_id),
    campaign: meta[String(r.campaign_id)]?.label,
    text: `"${r.search_term}" cost ${usd(r.sp)} for ${r.cl} click${num(r.cl) === 1 ? "" : "s"} (${usd(num(r.sp) / num(r.cl))}/click)${num(r.cv) > 0 ? `, ${num(r.cv).toFixed(1)} conv` : ", 0 conv"}`,
    metrics: { term: r.search_term, spend: num(r.sp), clicks: num(r.cl), conv: num(r.cv), date: d1 },
  }));
}

// A Search campaign spending on anything but Google Search (a Display or Search
// Partners leak can burn budget for weeks before anyone notices).
async function alertNetworkLeak(c, meta) {
  const search = c.campaignIds.filter((id) => meta[id].channel === "SEARCH");
  if (!search.length) return [];
  const rows = await q(`
    SELECT id, ad_network_type AS net, sum(cost_micros)/1e6 AS sp, sum(conversions) AS cv
    FROM ${S(c)}.campaign_stats
    WHERE id IN (${idList(search)}) AND date BETWEEN '${dayET(-3)}' AND '${dayET(-1)}' AND ad_network_type != 'SEARCH'
    GROUP BY id, net HAVING sp >= ${num(c.alerts.leak_min_spend_3d)} ORDER BY sp DESC`);
  return rows.map((r) => ({
    type: "network_leak",
    severity: "high",
    campaignId: String(r.id),
    campaign: meta[String(r.id)]?.label,
    text: `Search campaign spent ${usd(r.sp)} on ${netLabel(r.net)} in the last 3 days (${num(r.cv).toFixed(1)} conv). Check its network settings.`,
    metrics: { network: r.net, spend: num(r.sp), conv: num(r.cv) },
  }));
}
function netLabel(n) {
  return { CONTENT: "the Display Network", SEARCH_PARTNERS: "Search Partners", YOUTUBE: "YouTube", GMAIL: "Gmail" }[n] || n;
}

// Settings changes since the previous run (or the last 7 days on the first run).
// History tables snapshot on every sync, so only rows whose VALUES differ from
// the row before them count as a change.
async function alertChanges(c, meta, sinceIso) {
  const ids = idList(c.campaignIds);
  const since = sinceIso || new Date(Date.now() - 7 * 86400000).toISOString();
  const lookback = new Date(new Date(since).getTime() - 45 * 86400000).toISOString().slice(0, 19).replace("T", " ");
  const specs = [
    {
      what: "bidding",
      sql: `SELECT campaign_id AS k, updated_at, type, round(target_cpa_micros/1e6) AS tcpa, target_roas AS troas, round(cpc_bid_ceiling_micros/1e6) AS ceiling
            FROM ${S(c)}.campaign_bidding_strategy_history WHERE campaign_id IN (${ids}) AND updated_at >= '${lookback}' ORDER BY k, updated_at`,
    },
    {
      what: "budget",
      sql: `SELECT campaign_id AS k, updated_at, round(amount_micros/1e6) AS daily_budget
            FROM ${S(c)}.campaign_budget_history WHERE campaign_id IN (${ids}) AND updated_at >= '${lookback}' ORDER BY k, updated_at`,
    },
    {
      what: "networks",
      sql: `SELECT campaign_id AS k, updated_at, target_content_network AS display, target_search_network AS search_partners, target_partner_search_network AS partner_network
            FROM ${S(c)}.campaign_network_setting_history WHERE campaign_id IN (${ids}) AND updated_at >= '${lookback}' ORDER BY k, updated_at`,
    },
    {
      what: "campaign",
      sql: `SELECT id AS k, updated_at, status, name, ai_max_setting_enable_ai_max AS ai_max
            FROM ${S(c)}.campaign_history WHERE id IN (${ids}) AND updated_at >= '${lookback}' ORDER BY k, updated_at`,
    },
    {
      what: "geo",
      sql: `SELECT campaign_id AS k, updated_at, positive_geo_target_type AS geo_mode
            FROM ${S(c)}.campaign_geo_target_type_setting_history WHERE campaign_id IN (${ids}) AND updated_at >= '${lookback}' ORDER BY k, updated_at`,
    },
  ];
  const out = [];
  for (const spec of specs) {
    let rows;
    try { rows = await q(spec.sql); } catch (e) { console.warn(`[gcore] change scan ${spec.what} failed: ${e.message}`); continue; }
    const prev = {};
    for (const r of rows) {
      const k = String(r.k);
      const vals = { ...r };
      delete vals.k; delete vals.updated_at;
      const p = prev[k];
      prev[k] = vals;
      if (!p) continue;
      const diff = Object.keys(vals).filter((f) => String(p[f]) !== String(vals[f]));
      if (!diff.length) continue;
      if (new Date(String(r.updated_at).replace(" ", "T") + "Z") <= new Date(since)) continue;
      out.push({
        type: "change",
        severity: "info",
        campaignId: k,
        campaign: meta[k]?.label,
        text: `${diff.filter((f) => !(spec.what === "bidding" && diff.includes("type") && f !== "type" && isEmptyVal(vals[f]))).map((f) => `${FIELD_LABEL[f] || f} ${fmtField(f, p[f])} → ${fmtField(f, vals[f])}`).join(", ")} (${fmtWhen(r.updated_at)})`,
        metrics: { what: spec.what, at: r.updated_at, before: pick(p, diff), after: pick(vals, diff) },
      });
    }
  }

  // Keyword adds / pauses / removals in these campaigns — one summary line each.
  try {
    const kw = await q(`
      WITH ag AS (SELECT id, argMax(campaign_id, updated_at) AS cid FROM ${S(c)}.ad_group_history GROUP BY id)
      SELECT ag.cid AS k, k.ad_group_id AS g, k.id AS kid, k.updated_at AS updated_at, k.status AS status, k.keyword_text AS kw, k.negative AS neg
      FROM ${S(c)}.ad_group_criterion_history AS k INNER JOIN ag ON ag.id = k.ad_group_id
      WHERE ag.cid IN (${ids}) AND k.type = 'KEYWORD' AND k.updated_at >= '${lookback}'
      ORDER BY g, kid, updated_at`);
    const prev = {};
    const summary = {};
    for (const r of kw) {
      const key = `${r.g}~${r.kid}`;
      const p = prev[key];
      prev[key] = r;
      const after = new Date(String(r.updated_at).replace(" ", "T") + "Z") > new Date(since);
      if (!after) continue;
      let ev = null;
      if (!p) ev = r.neg ? "negative added" : "keyword added";
      else if (p.status !== r.status) ev = `${r.neg ? "negative" : "keyword"} ${String(r.status).toLowerCase()}`;
      if (!ev) continue;
      const s = (summary[r.k] ||= {});
      (s[ev] ||= []).push(r.kw);
    }
    for (const [k, evs] of Object.entries(summary)) {
      for (const [ev, list] of Object.entries(evs)) {
        out.push({
          type: "change",
          severity: "info",
          campaignId: String(k),
          campaign: meta[String(k)]?.label,
          text: `${list.length} ${ev}: ${list.slice(0, 6).map((x) => `"${x}"`).join(", ")}${list.length > 6 ? "…" : ""}`,
          metrics: { what: "keywords", event: ev, keywords: list },
        });
      }
    }
  } catch (e) {
    console.warn(`[gcore] keyword change scan failed: ${e.message}`);
  }
  return out;
}
const FIELD_LABEL = {
  type: "bid strategy", tcpa: "target CPA", troas: "target ROAS", ceiling: "max CPC limit", daily_budget: "daily budget",
  display: "Display Network", search_partners: "Search Partners", partner_network: "Google partner network", search_network: "Search network",
  status: "status", name: "name", ai_max: "AI Max", geo_mode: "location targeting",
};
const BID_LABEL = {
  MAXIMIZE_CONVERSION_VALUE: "Max Conversion Value", MAXIMIZE_CONVERSIONS: "Max Conversions", MANUAL_CPC: "Manual CPC",
  TARGET_ROAS: "Target ROAS", TARGET_CPA: "Target CPA", TARGET_IMPRESSION_SHARE: "Target Impression Share", TARGET_SPEND: "Max Clicks",
};
const isEmptyVal = (v) => v === null || v === undefined || v === "" || Number(v) === 0;
function fmtField(f, v) {
  if (isEmptyVal(v) && ["tcpa", "troas", "ceiling"].includes(f)) return "none";
  if (f === "type") return BID_LABEL[v] || v;
  if (["tcpa", "ceiling", "daily_budget"].includes(f)) return usd(v);
  if (f === "troas") return `${Math.round(Number(v) * 100)}%`;
  if (f === "geo_mode") return { PRESENCE: "Presence", PRESENCE_OR_INTEREST: "Presence or interest" }[v] || v;
  return fmtVal(v);
}
function fmtWhen(ts) {
  return new Date(String(ts).replace(" ", "T") + "Z").toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
}
const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
function fmtVal(v) {
  if (v === null || v === undefined || v === "") return "—";
  if (v === true) return "on";
  if (v === false) return "off";
  return String(v);
}

// Conversions gone quiet. Conversions here are HubSpot offline imports dated to
// the CLICK, so recent days always read low — the rule compares a full 7-day
// window against the 60-day rate and only fires when an expected ≥5 became 0,
// which lag alone doesn't explain.
async function alertQuiet(c, meta) {
  const w = num(c.alerts.quiet_window_days) || 7;
  const end = dayET(-2);
  const start = dayET(-(w + 1));
  const bStart = dayET(-(w + 61));
  const bEnd = dayET(-(w + 2));
  const rows = await q(`
    SELECT id,
           sumIf(conversions, date BETWEEN '${start}' AND '${end}') AS recent,
           sumIf(conversions, date BETWEEN '${bStart}' AND '${bEnd}') / 60 * ${w} AS expected,
           sumIf(cost_micros, date BETWEEN '${start}' AND '${end}') / 1e6 AS sp
    FROM ${S(c)}.campaign_stats WHERE id IN (${idList(c.campaignIds)}) GROUP BY id`);
  const out = [];
  const tot = rows.reduce((a, r) => ({ recent: a.recent + num(r.recent), expected: a.expected + num(r.expected) }), { recent: 0, expected: 0 });
  if (tot.recent === 0 && tot.expected >= num(c.alerts.quiet_min_expected)) {
    out.push({
      type: "quiet_conversions",
      severity: "high",
      campaignId: null,
      campaign: "All core campaigns",
      text: `0 conversions across every core campaign in the last ${w} complete days, vs ~${tot.expected.toFixed(0)} expected. Possible tracking or offline-import break.`,
      metrics: tot,
    });
    return out;
  }
  for (const r of rows) {
    if (num(r.recent) === 0 && num(r.expected) >= num(c.alerts.quiet_min_expected)) {
      out.push({
        type: "quiet_conversions",
        severity: "warn",
        campaignId: String(r.id),
        campaign: meta[String(r.id)]?.label,
        text: `0 conversions in the last ${w} complete days (~${num(r.expected).toFixed(1)} expected) on ${usd(r.sp)} spend.`,
        metrics: { recent: num(r.recent), expected: num(r.expected), spend: num(r.sp) },
      });
    }
  }
  return out;
}

// Yesterday's spend ≥ 2× the trailing 14-day average and ≥ $500 above it.
// Yesterday may still be partial, which only makes this more conservative.
async function alertSpendSpike(c, meta) {
  const rows = await q(`
    SELECT id,
           sumIf(cost_micros, date = '${dayET(-1)}') / 1e6 AS y,
           sumIf(cost_micros, date BETWEEN '${dayET(-15)}' AND '${dayET(-2)}') / 1e6 / 14 AS avg14
    FROM ${S(c)}.campaign_stats WHERE id IN (${idList(c.campaignIds)}) GROUP BY id`);
  return rows
    .filter((r) => num(r.avg14) > 0 && num(r.y) >= num(r.avg14) * num(c.alerts.spike_ratio) && num(r.y) - num(r.avg14) >= num(c.alerts.spike_min_extra))
    .map((r) => ({
      type: "spend_spike",
      severity: "warn",
      campaignId: String(r.id),
      campaign: meta[String(r.id)]?.label,
      text: `Spent ${usd(r.y)} yesterday vs a ${usd(r.avg14)}/day 14-day average (${(num(r.y) / num(r.avg14)).toFixed(1)}×).`,
      metrics: { yesterday: num(r.y), avg14: num(r.avg14) },
    }));
}

// Enabled ads that Google disapproved. `prevIds` = ads already reported, so a
// long-running disapproval is a one-line reminder, not a daily wall.
async function alertDisapproved(c, meta, prevIds = new Set()) {
  const rows = await q(`
    WITH ag AS (SELECT id, argMax(campaign_id, updated_at) AS cid, argMax(status, updated_at) AS gst FROM ${S(c)}.ad_group_history GROUP BY id),
         a AS (SELECT ad_group_id, id, argMax(status, updated_at) AS st, argMax(policy_summary_approval_status, updated_at) AS ap, argMax(name, updated_at) AS nm
               FROM ${S(c)}.ad_history GROUP BY ad_group_id, id)
    SELECT ag.cid AS cid, a.ad_group_id AS g, a.id AS ad, a.nm AS nm
    FROM a INNER JOIN ag ON ag.id = a.ad_group_id
    WHERE ag.cid IN (${idList(c.campaignIds)}) AND a.st = 'ENABLED' AND ag.gst = 'ENABLED' AND a.ap = 'DISAPPROVED'`);
  const fresh = rows.filter((r) => !prevIds.has(String(r.ad)));
  const out = fresh.map((r) => ({
    type: "disapproved_ad",
    severity: "warn",
    campaignId: String(r.cid),
    campaign: meta[String(r.cid)]?.label,
    text: `Ad ${r.ad}${r.nm ? ` ("${r.nm}")` : ""} in ad group ${r.g} is DISAPPROVED and not serving.`,
    metrics: { adId: String(r.ad), adGroupId: String(r.g) },
  }));
  const ongoing = rows.length - fresh.length;
  if (ongoing > 0) {
    out.push({ type: "disapproved_ad", severity: "info", campaignId: null, campaign: "Core campaigns", text: `${ongoing} previously reported ad${ongoing === 1 ? " is" : "s are"} still disapproved.`, metrics: { ongoing } });
  }
  return { alerts: out, adIds: rows.map((r) => String(r.ad)) };
}

// Every final URL that took spend in the last 7 days, fetched for real.
async function alertLandingPages(c, meta) {
  const rows = await q(`
    SELECT campaign_id, unexpanded_final_url AS u, sum(cost_micros)/1e6 AS sp
    FROM ${S(c)}.landing_page_stats
    WHERE campaign_id IN (${idList(c.campaignIds)}) AND date >= '${dayET(-7)}'
    GROUP BY campaign_id, u HAVING sp > 0 ORDER BY sp DESC`);
  const urls = new Map();
  for (const r of rows) {
    const clean = String(r.u || "").split("{")[0].split("?")[0].trim();
    if (!/^https?:\/\//.test(clean)) continue;
    const e = urls.get(clean) || { url: clean, spend: 0, campaigns: new Set() };
    e.spend += num(r.sp);
    e.campaigns.add(String(r.campaign_id));
    urls.set(clean, e);
  }
  const list = [...urls.values()].sort((a, b) => b.spend - a.spend).slice(0, num(c.alerts.landing_page_max_urls) || 60);
  const out = [];
  let unverified = 0;
  await Promise.all(list.map(async (e) => {
    let status = null, err = null;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 12000);
      const res = await fetch(e.url, { redirect: "follow", signal: ctl.signal, // Framer 403s non-browser user agents, so identify as a browser.
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36 LPCheck" } });
      clearTimeout(t);
      status = res.status;
    } catch (x) { err = x.name === "AbortError" ? "timeout" : x.message; }
    // 403/429 = the site refused the checker, not a broken page — count it as
    // unverified instead of alerting (a false "page is down" every morning).
    if (status === 403 || status === 429) { unverified++; return; }
    if (err || status >= 400) {
      out.push({
        type: "landing_page",
        severity: "high",
        campaignId: [...e.campaigns][0],
        campaign: [...e.campaigns].map((id) => meta[id]?.label || id).join(", "),
        text: `${e.url} returned ${err ? err : `HTTP ${status}`}. It took ${usd(e.spend)} of spend in the last 7 days.`,
        metrics: { url: e.url, status, error: err, spend7: e.spend },
      });
    }
  }));
  return { alerts: out, checked: list.length, unverified };
}

// ===========================================================================
// 2. NEGATIVE-KEYWORD PROPOSALS
// ===========================================================================

// Everything that already blocks a term in a campaign: campaign negatives,
// ad-group negatives, and the shared lists attached to it.
async function existingNegatives(c, ids) {
  const out = Object.fromEntries(ids.map((id) => [id, []]));
  const camp = await q(`
    SELECT campaign_id AS cid, argMax(keyword_text, updated_at) AS t, argMax(keyword_match_type, updated_at) AS m,
           argMax(negative, updated_at) AS neg, argMax(status, updated_at) AS st
    FROM ${S(c)}.campaign_criterion_history WHERE campaign_id IN (${idList(ids)}) AND type = 'KEYWORD'
    GROUP BY campaign_id, id`);
  for (const r of camp) if (r.neg && r.st !== "REMOVED") out[String(r.cid)]?.push({ text: r.t, match: r.m });

  const grp = await q(`
    WITH ag AS (SELECT id, argMax(campaign_id, updated_at) AS cid FROM ${S(c)}.ad_group_history GROUP BY id)
    SELECT ag.cid AS cid, argMax(k.keyword_text, k.updated_at) AS t, argMax(k.keyword_match_type, k.updated_at) AS m,
           argMax(k.negative, k.updated_at) AS neg, argMax(k.status, k.updated_at) AS st
    FROM ${S(c)}.ad_group_criterion_history AS k INNER JOIN ag ON ag.id = k.ad_group_id
    WHERE ag.cid IN (${idList(ids)}) AND k.type = 'KEYWORD' GROUP BY ag.cid, k.ad_group_id, k.id`);
  for (const r of grp) if (r.neg && r.st !== "REMOVED") out[String(r.cid)]?.push({ text: r.t, match: r.m });

  const shared = await q(`
    WITH css AS (SELECT campaign_id, shared_set_id, argMax(status, updated_at) AS st
                 FROM ${S(c)}.campaign_shared_set_history WHERE campaign_id IN (${idList(ids)}) GROUP BY campaign_id, shared_set_id),
         mem AS (SELECT shared_set_id, id, argMax(keyword_text, updated_at) AS t, argMax(keyword_match_type, updated_at) AS m,
                        argMax(_fivetran_active, updated_at) AS act
                 FROM ${S(c)}.shared_criterion_history GROUP BY shared_set_id, id)
    SELECT css.campaign_id AS cid, mem.t AS t, mem.m AS m
    FROM css INNER JOIN mem ON mem.shared_set_id = css.shared_set_id
    WHERE css.st = 'ENABLED' AND mem.act = true AND mem.t != ''`);
  for (const r of shared) out[String(r.cid)]?.push({ text: r.t, match: r.m });
  return out;
}

// Active positive keywords per campaign — a negative must never block its own
// campaign's keyword.
async function positiveKeywords(c, ids) {
  const rows = await q(`
    WITH ag AS (SELECT id, argMax(campaign_id, updated_at) AS cid FROM ${S(c)}.ad_group_history GROUP BY id)
    SELECT ag.cid AS cid, argMax(k.keyword_text, k.updated_at) AS t, argMax(k.negative, k.updated_at) AS neg, argMax(k.status, k.updated_at) AS st
    FROM ${S(c)}.ad_group_criterion_history AS k INNER JOIN ag ON ag.id = k.ad_group_id
    WHERE ag.cid IN (${idList(ids)}) AND k.type = 'KEYWORD' GROUP BY ag.cid, k.ad_group_id, k.id`);
  const out = Object.fromEntries(ids.map((id) => [id, new Set()]));
  for (const r of rows) if (!r.neg && r.st !== "REMOVED") out[String(r.cid)]?.add(norm(r.t));
  return out;
}

// Search terms tied to a real HubSpot outcome: a deal's utm_term, or the `kw=`
// value on a contact's first page view (our ads' final-URL param). A term that
// produced a deal is never proposed, whatever its Google conversion count says.
async function hubspotTerms(c) {
  const set = new Set();
  try {
    const deals = await q(`SELECT DISTINCT lower(property_utm_term) AS t FROM ${c.hubspot_schema}.deal WHERE is_deleted = false AND property_utm_term IS NOT NULL AND property_utm_term != ''`);
    for (const r of deals) set.add(norm(r.t));
    const contacts = await q(`
      SELECT property_hs_analytics_first_url AS u FROM ${c.hubspot_schema}.contact
      WHERE property_hs_analytics_first_url LIKE '%kw=%' AND property_createdate >= '2025-01-01'`);
    for (const r of contacts) {
      const m = String(r.u).match(/[?&]kw=([^&#]*)/);
      if (m) { try { set.add(norm(decodeURIComponent(m[1].replace(/\+/g, " ")))); } catch { set.add(norm(m[1])); } }
    }
  } catch (e) {
    // Fail CLOSED: without this guard we could negate a deal-producing term, so
    // no proposals are made at all on a day it can't be checked.
    throw new Error(`HubSpot term guard unavailable (${e.message}) — no negatives proposed today`);
  }
  return set;
}

// prior: Set of "campaignId|term|match" for every term ever proposed (any status),
// so a rejected term is never re-proposed and nothing is queued twice.
async function proposeNegatives(c, meta, prior) {
  const ids = c.campaignIds.filter((id) => c.campaigns[id].negatives);
  if (!ids.length) return { proposals: [], stats: {} };
  const n = c.negatives;
  const since = dayET(-num(n.lookback_days));

  const [terms, everConverted, negs, positives, hsTerms] = await Promise.all([
    q(`SELECT campaign_id AS cid, search_term AS t, sum(cost_micros)/1e6 AS sp, sum(clicks) AS cl, sum(conversions) AS cv
       FROM ${S(c)}.search_term_stats WHERE campaign_id IN (${idList(ids)}) AND date >= '${since}'
       GROUP BY cid, t`),
    q(`SELECT lower(search_term) AS t FROM ${S(c)}.search_term_stats GROUP BY t HAVING sum(conversions) > 0`),
    existingNegatives(c, ids),
    positiveKeywords(c, ids),
    hubspotTerms(c),
  ]);
  const converted = new Set(everConverted.map((r) => norm(r.t)));
  const intent = new RegExp(`\\b(${n.intent_regex})`, "i");
  const protect = new RegExp(`\\b(${n.protect_regex})\\b`, "i");
  const brand = c.brandTerms.map((b) => wordRe(norm(b)));
  const comps = c.competitorNames.map((name) => ({ name: norm(name), re: wordRe(norm(name)) }));
  const stats = { termsScanned: terms.length, skipped: {} };
  const skip = (why) => { stats.skipped[why] = (stats.skipped[why] || 0) + 1; };

  const proposals = [];
  const compAgg = {}; // cid -> competitor -> {spend, clicks, conv, terms[]}

  for (const r of terms) {
    const cid = String(r.cid);
    const role = c.campaigns[cid].role;
    const t = norm(r.t);
    const sp = num(r.sp), cv = num(r.cv), cl = num(r.cl);
    if (!t) continue;
    const comp = comps.find((x) => x.re.test(t));

    // Competitor names inside a non-brand campaign → aggregate; proposed below
    // as one PHRASE negative per competitor (the Competitors campaign owns them).
    if (comp && role === "nonbrand") {
      const a = ((compAgg[cid] ||= {})[comp.name] ||= { spend: 0, clicks: 0, conv: 0, terms: [], hs: false, converted: false });
      a.spend += sp; a.clicks += cl; a.conv += cv; a.terms.push(t);
      if (hsTerms.has(t)) a.hs = true;
      if (converted.has(t)) a.converted = true;
      continue;
    }
    if (comp && role === "competitors") { skip("competitor term in Competitors campaign"); continue; }
    if (sp < num(n.min_spend)) continue;
    if (cv > 0) { skip("converted here"); continue; }
    if (brand.some((re) => re.test(t))) { skip("brand term"); continue; }
    if (converted.has(t)) { skip("converted in another campaign"); continue; }
    if (hsTerms.has(t)) { skip("tied to a HubSpot deal/contact"); continue; }
    if (positives[cid].has(t)) { skip("is this campaign's own keyword"); continue; }
    // A close variant of one of the campaign's own keywords ("crm software free
    // trial" in a campaign bidding on "free crm software") is core intent that is over-priced,
    // not irrelevant. That's a bidding problem; a negative would cut real demand.
    const ts = stems(t);
    if ([...positives[cid]].some((p) => stems(p).every((w) => ts.includes(w)))) { skip("close variant of own keyword"); continue; }
    if (protect.test(t)) { skip("product-intent term (bidding problem, not a negative)"); continue; }
    if (!validKeywordText(t)) { skip("not valid keyword text"); continue; }
    if (covered(t, negs[cid])) { skip("already blocked"); continue; }
    const key = `${cid}|${t}|${n.match_type}`;
    if (prior.has(key)) { skip("already proposed before"); continue; }
    const klass = intent.test(t) ? "review" : "junk";
    proposals.push({
      campaignId: cid,
      campaign: meta[cid].label,
      term: t,
      matchType: n.match_type,
      klass,
      reason: klass === "junk"
        ? `Off-topic. ${usd(sp)} spent, ${cl} click${cl === 1 ? "" : "s"}, 0 conversions in ${n.lookback_days}d, no HubSpot deal.`
        : `On-topic but wasted: ${usd(sp)} spent, ${cl} click${cl === 1 ? "" : "s"}, 0 conversions in ${n.lookback_days}d, no HubSpot deal. Check it isn't a query we want.`,
      metrics: { spend: sp, clicks: cl, conv: cv, lookbackDays: num(n.lookback_days) },
    });
  }

  for (const [cid, byComp] of Object.entries(compAgg)) {
    for (const [name, a] of Object.entries(byComp)) {
      if (a.spend < num(n.competitor_min_spend) || a.conv > 0 || a.hs || a.converted) continue;
      if (!validKeywordText(name) || covered(name, negs[cid])) continue;
      // A PHRASE negative on the name also blocks longer terms; make sure none of
      // this campaign's own keywords contain it.
      if ([...positives[cid]].some((p) => wordRe(name).test(p))) { skip("competitor name inside own keyword"); continue; }
      const key = `${cid}|${name}|PHRASE`;
      if (prior.has(key)) continue;
      proposals.push({
        campaignId: cid,
        campaign: meta[cid].label,
        term: name,
        matchType: "PHRASE",
        klass: "competitor",
        reason: `Competitor searches belong to the competitor campaign. ${a.terms.length} "${name}" term${a.terms.length === 1 ? "" : "s"} here cost ${usd(a.spend)}, 0 conversions in ${n.lookback_days}d.`,
        metrics: { spend: a.spend, clicks: a.clicks, conv: 0, terms: a.terms.slice(0, 10), lookbackDays: num(n.lookback_days) },
      });
    }
  }

  proposals.sort((a, b) => b.metrics.spend - a.metrics.spend);
  const capped = proposals.slice(0, num(n.max_per_run) || 30);
  stats.eligible = proposals.length;
  stats.proposed = capped.length;
  stats.deferred = proposals.length - capped.length; // picked up by later runs
  return { proposals: capped, stats };
}

// ===========================================================================
// 3. WEEKLY RECOMMENDATIONS (recommend-only)
// ===========================================================================
async function weekly(c, meta) {
  const ids = idList(c.campaignIds);
  const end = dayET(-2), start = dayET(-29), pEnd = dayET(-30), pStart = dayET(-57), s90 = dayET(-91);
  const hi = num(c.weekly.high_cpc) || 100;

  const [perf, cpcBand, lp, bidHist] = await Promise.all([
    q(`SELECT id,
          sumIf(cost_micros, date BETWEEN '${start}' AND '${end}')/1e6 AS sp,
          sumIf(conversions, date BETWEEN '${start}' AND '${end}') AS cv,
          sumIf(cost_micros, date BETWEEN '${pStart}' AND '${pEnd}')/1e6 AS psp,
          sumIf(conversions, date BETWEEN '${pStart}' AND '${pEnd}') AS pcv,
          sumIf(cost_micros, date BETWEEN '${s90}' AND '${end}')/1e6 AS sp90,
          sumIf(cost_micros, date BETWEEN '${dayET(-8)}' AND '${end}' AND ad_network_type != 'SEARCH')/1e6 AS nonsearch,
          sumIf(cost_micros, date BETWEEN '${dayET(-8)}' AND '${end}')/1e6 AS sp7
       FROM ${S(c)}.campaign_stats WHERE id IN (${ids}) GROUP BY id`),
    q(`SELECT campaign_id AS cid, sum(sp) AS vis, sumIf(sp, sp/cl >= ${hi}) AS hi, sumIf(cv, sp/cl >= ${hi}) AS hicv
       FROM (SELECT campaign_id, date, search_term, sum(cost_micros)/1e6 AS sp, sum(clicks) AS cl, sum(conversions) AS cv
             FROM ${S(c)}.search_term_stats WHERE campaign_id IN (${ids}) AND date BETWEEN '${start}' AND '${end}' AND clicks > 0
             GROUP BY campaign_id, date, search_term)
       GROUP BY cid`),
    q(`SELECT campaign_id AS cid, unexpanded_final_url AS u, sum(cost_micros)/1e6 AS sp
       FROM ${S(c)}.landing_page_stats WHERE campaign_id IN (${ids}) AND date BETWEEN '${start}' AND '${end}' GROUP BY cid, u`),
    q(`SELECT campaign_id AS k, updated_at, type, target_cpa_micros AS tcpa, target_roas AS troas
       FROM ${S(c)}.campaign_bidding_strategy_history WHERE campaign_id IN (${ids}) AND updated_at >= '${dayET(-75)}' ORDER BY k, updated_at`),
  ]);

  // Bidding changes in the 28-day window (value-diffed like the change alerts).
  const bidChanges = {};
  const lastBidChange = {};
  const prev = {};
  for (const r of bidHist) {
    const k = String(r.k);
    const v = `${r.type}|${r.tcpa}|${r.troas}`;
    if (prev[k] !== undefined && prev[k] !== v && String(r.updated_at).slice(0, 10) >= start) {
      bidChanges[k] = (bidChanges[k] || 0) + 1;
      lastBidChange[k] = { at: String(r.updated_at).slice(0, 10), from: prev[k].split("|")[0], to: r.type };
    }
    prev[k] = v;
  }

  // Landing mix: share of spend NOT on an /ads/ page, the homepage or /pricing.
  const lpMix = {};
  for (const r of lp) {
    const cid = String(r.cid);
    const p = String(r.u || "").split("{")[0].split("?")[0].replace(/^https?:\/\/[^/]+/, "") || "/";
    const deep = !(p.startsWith("/ads/") || p === "/" || p.startsWith("/pricing"));
    const m = (lpMix[cid] ||= { total: 0, deep: 0 });
    m.total += num(r.sp);
    if (deep) m.deep += num(r.sp);
  }

  // HubSpot outcomes per campaign over 90 days, each metric on its own date:
  // deals by create date, qualified by qualified date (clients/sources.json
  // hubspot.qualified_date_field), won by close date. Multi-touch membership on
  // the source-detail field (hubspot.display.source_detail_2) / utm_campaign —
  // non-additive across campaigns, fine for a per-campaign ratio.
  const hs = {};
  const hsCfg = require("./sources").hubspot;
  const created = `property_createdate >= '${s90}'`;
  const qualified = hsCfg.qualifiedDateField ? `${hsCfg.qualifiedDateField} >= '${s90}'` : "false";
  const detailField = hsCfg.display.sourceDetail2;
  const won = `property_hs_is_closed_won = true AND property_closedate >= '${s90}'`;
  for (const id of c.campaignIds) {
    const pats = (c.campaigns[id].hubspot || []).map((p) => p.replace(/'/g, "''").toLowerCase());
    if (!pats.length) continue;
    const cond = pats.map((p) => (detailField ? `lower(${detailField}) LIKE '%${p}%' OR ` : "") + `lower(property_utm_campaign) LIKE '%${p}%'`).join(" OR ");
    try {
      const [r] = await q(`
        SELECT countIf(${created}) AS deals, countIf(${qualified}) AS qual,
               sumIf(property_amount_in_home_currency, ${qualified}) AS qamt,
               countIf(${won}) AS won, sumIf(property_amount_in_home_currency, ${won}) AS wamt
        FROM ${c.hubspot_schema}.deal
        WHERE is_deleted = false AND (${created} OR ${qualified} OR ${won}) AND (${cond})`);
      hs[id] = { deals: num(r?.deals), qual: num(r?.qual), qamt: num(r?.qamt), won: num(r?.won), wamt: num(r?.wamt) };
    } catch (e) { console.warn(`[gcore] hubspot ${id}: ${e.message}`); }
  }

  const rows = [];
  const recs = [];
  const add = (id, severity, text) => recs.push({ campaignId: id, campaign: meta[id].label, severity, text });

  for (const id of c.campaignIds) {
    const m = meta[id];
    if (m.status && m.status !== "ENABLED") continue;
    const p = perf.find((x) => String(x.id) === id) || {};
    const sp = num(p.sp), cv = num(p.cv), psp = num(p.psp), pcv = num(p.pcv);
    const cpa = cv ? sp / cv : null, pcpa = pcv ? psp / pcv : null;
    const h = hs[id] || null;
    const ppd = h && num(p.sp90) > 0 ? h.qamt / num(p.sp90) : null;
    const band = cpcBand.find((x) => String(x.cid) === id);
    const hiShare = band && num(band.vis) > 0 ? num(band.hi) / num(band.vis) : 0;
    const mix = lpMix[id];
    const deepShare = mix && mix.total > 0 ? mix.deep / mix.total : 0;
    // Last 7 days only, so a leak that was already fixed stops being flagged.
    const nonSearchShare = m.channel === "SEARCH" && num(p.sp7) > 0 ? num(p.nonsearch) / num(p.sp7) : 0;
    rows.push({ id, label: m.label, spend28: sp, conv28: cv, cpa28: cpa, cpaPrev: pcpa, spendPrev: psp, pipelinePerDollar90: ppd, hubspot90: h, bidding: m.bidding });

    if (cpa && pcpa && cpa >= pcpa * 1.3 && sp >= psp * 1.1)
      add(id, "high", `Cost per conversion rose ${pctd(cpa / pcpa - 1)} (${usd(pcpa)} → ${usd(cpa)}) while spend rose ${pctd(sp / psp - 1)}. Hold the budget until it recovers.`);
    if (["MAXIMIZE_CONVERSION_VALUE", "MAXIMIZE_CONVERSIONS"].includes(m.bidding) && !m.tcpa && !num(m.troas) && hiShare >= 0.2)
      add(id, "high", `${pctd(hiShare)} of visible search-term spend went to clicks ≥ ${usd(hi)} (${usd(band.hi)} for ${num(band.hicv).toFixed(1)} conv) under ${bidLabel(m.bidding)} with no target. A portfolio strategy with a max-CPC limit would stop these.`);
    if (nonSearchShare >= 0.05)
      add(id, "high", `${pctd(nonSearchShare)} of this Search campaign's spend in the last 7 days (${usd(p.nonsearch)}) ran outside Google Search. Turn off Display / Search Partners.`);
    if (deepShare >= 0.15 && mix.total >= 1000)
      add(id, "med", `${pctd(deepShare)} of spend (${usd(mix.deep)}) landed on blog / guide / tool pages, not an ad page, the homepage or /pricing. Add URL exclusions to final-URL expansion.`);
    if (ppd !== null && num(p.sp90) >= 10000 && ppd < 0.3)
      add(id, "med", `Weak pipeline return: ${usd(h.qamt)} qualified pipeline on ${usd(p.sp90)} spend in 90 days (${ppd.toFixed(2)} per $1).`);
    if (sp >= 2000 && cv === 0 && h && h.deals === 0)
      add(id, "med", `${usd(sp)} in 28 days with 0 conversions and 0 HubSpot deals in 90 days. Decide what this campaign is for, or move the money.`);
    const lb = lastBidChange[id];
    if (lb && (bidChanges[id] || 0) === 1 && cpa && pcpa && cpa >= pcpa * 1.5)
      add(id, "high", `Cost per conversion is up ${pctd(cpa / pcpa - 1)} (${usd(pcpa)} → ${usd(cpa)}) since the bid strategy changed from ${BID_LABEL[lb.from] || lb.from} to ${BID_LABEL[lb.to] || lb.to} on ${lb.at}. Consider reverting.`);
    if ((bidChanges[id] || 0) >= 2)
      add(id, "med", `Bid strategy changed ${bidChanges[id]}× in 28 days. Each change restarts learning; leave it for 4+ weeks.`);
    if (m.geo === "PRESENCE_OR_INTEREST" && m.channel === "SEARCH")
      add(id, "low", `Location targeting is "Presence or interest", so people outside the US/CA who search about it can see ads. Switch to "Presence".`);
    if (ppd !== null && ppd >= 2 && cpa && pcpa && cpa <= pcpa)
      add(id, "low", `Strongest return in the account (${ppd.toFixed(1)} pipeline per $1, CPA steady or better). Candidate for more budget.`);
  }
  const order = { high: 0, med: 1, low: 2 };
  recs.sort((a, b) => order[a.severity] - order[b.severity]);
  return { window: { start, end }, rows, recs };
}
const pctd = (x) => `${Math.round(x * 100)}%`;
const bidLabel = (b) => ({ MAXIMIZE_CONVERSION_VALUE: "Max Conversion Value", MAXIMIZE_CONVERSIONS: "Max Conversions" }[b] || b);
function usd(n) { return `$${r0(n).toLocaleString("en-US")}`; }

// ===========================================================================
// Orchestration
// ===========================================================================
// ctx: { sinceIso, priorNegativeKeys:Set, reportedDisapprovedIds:Set, weekly:bool }
async function run(ctx = {}) {
  const c = config();
  const meta = await campaignMeta(c);
  const errors = [];
  const safe = async (name, fn, fallback) => {
    try { return await fn(); } catch (e) { errors.push(`${name}: ${e.message}`); console.error(`[gcore] ${name} failed:`, e.message); return fallback; }
  };

  const alerts = [];
  alerts.push(...await safe("network_leak", () => alertNetworkLeak(c, meta), []));
  alerts.push(...await safe("quiet", () => alertQuiet(c, meta), []));
  const lpRes = await safe("landing_pages", () => alertLandingPages(c, meta), { alerts: [], checked: 0 });
  alerts.push(...lpRes.alerts);
  const dis = await safe("disapproved", () => alertDisapproved(c, meta, ctx.reportedDisapprovedIds || new Set()), { alerts: [], adIds: [] });
  alerts.push(...dis.alerts);
  alerts.push(...await safe("spend_spike", () => alertSpendSpike(c, meta), []));
  alerts.push(...await safe("expensive_clicks", () => alertExpensiveClicks(c, meta), []));
  alerts.push(...await safe("changes", () => alertChanges(c, meta, ctx.sinceIso), []));

  const neg = await safe("negatives", () => proposeNegatives(c, meta, ctx.priorNegativeKeys || new Set()), { proposals: [], stats: { error: true } });

  const isWeekly = ctx.weekly ?? (new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" })).getDay() === num(c.weekly.weekday));
  const wk = isWeekly ? await safe("weekly", () => weekly(c, meta), null) : null;

  return {
    alerts,
    proposals: neg.proposals,
    negativeStats: neg.stats,
    weekly: wk,
    disapprovedAdIds: dis.adIds,
    landingPagesChecked: lpRes.checked,
    campaigns: Object.values(meta).map((m) => ({ id: m.id, label: m.label, status: m.status, channel: m.channel, bidding: m.bidding })),
    errors,
  };
}

// ===========================================================================
// Apply / undo (web service only — needs the Google Ads connector secrets)
// ===========================================================================
function newBatchKey() {
  return crypto.randomBytes(12).toString("hex");
}

async function applyNegative(google, n, { validateOnly = false } = {}) {
  const cid = google.customerId();
  const res = await google.mutate("campaignCriteria", [{
    create: {
      campaign: `customers/${cid}/campaigns/${n.campaign_id}`,
      negative: true,
      keyword: { text: n.term, matchType: n.match_type },
    },
  }], { validateOnly });
  return res.results?.[0]?.resourceName || null;
}

async function removeNegative(google, resourceName) {
  await google.mutate("campaignCriteria", [{ remove: resourceName }]);
}

module.exports = {
  config,
  run,
  newBatchKey,
  applyNegative,
  removeNegative,
  // exported for tests
  _covered: covered,
  _validKeywordText: validKeywordText,
};
