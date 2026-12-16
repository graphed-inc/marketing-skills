"use strict";

// Targeted adjustments to a LIVE Testers campaign, from a change file
// in clients/google-ads/adjustments/. The launch build (gads_bootstrap.js) only
// runs while both campaigns are paused; this is the tool for changes after launch.
//
// Guard rails:
//  - touches ONLY the Testers campaign id in client.config.json (or, for
//    keyword adds only, a campaign listed in client.config.json
//    `adjust_other_campaigns`), and only ad groups inside it (looked up live,
//    by exact name);
//  - `apply` needs both write locks: ACTUATOR_LIVE=true and writes.enabled
//    (src/gads_locks.js);
//  - four op kinds only: remove named campaign negatives, add PHRASE keywords,
//    add ad-group negatives, create a NEW ad group (keywords + ad-group
//    negatives + 3 RSAs, same A/B/C shape as the launch build). No bids,
//    budgets or settings, and never edits or removes an existing ad;
//  - idempotent: missing negatives aren't removed twice, existing keywords /
//    negatives are skipped, an ad group that already exists by name is skipped;
//  - `validate` = the identical batch with validateOnly=true.

const fs = require("fs");
const path = require("path");
const google = require("./google");
const gadsLocks = require("./gads_locks");

const ROOT = path.join(__dirname, "..");
const DIR = path.join(ROOT, "clients/google-ads/adjustments");
const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();

// Non-Testers campaigns a change file may target with `"campaign": "<key>"`,
// from client.config.json:
//   "adjust_other_campaigns": { "<key>": { "id": "<campaign id>", "name": "<exact campaign name>" } }
// Empty by default: a change file naming any other campaign is refused. Keyword
// adds only — the name is checked live so a stale id can't hit the wrong campaign.
function otherCampaigns() {
  let cfg = {};
  try { cfg = gadsLocks.clientConfig(); } catch { /* no config → none */ }
  const raw = cfg.adjust_other_campaigns && typeof cfg.adjust_other_campaigns === "object" ? cfg.adjust_other_campaigns : {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("_") || !v || !/^\d+$/.test(String(v.id || "")) || !v.name) continue;
    out[k] = { id: String(v.id), name: String(v.name) };
  }
  return out;
}
const OTHER_OPS = ["add_keywords"];

function listFiles() {
  return fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
}

function loadChange(file) {
  if (!listFiles().includes(file)) throw new Error(`unknown adjustment file "${file}" (have: ${listFiles().join(", ")})`);
  return JSON.parse(fs.readFileSync(path.join(DIR, file), "utf8"));
}

async function adsPost(body) {
  // google.post picks the transport (Graphed connection, or the service's own Google Ads keys).
  return google.post("googleAds:mutate", body);
}

async function buildPlan(file) {
  const change = loadChange(file);
  let id, label = "Testers";
  const others = otherCampaigns();
  if (change.campaign === "testing") {
    const cfg = gadsLocks.clientConfig();
    id = cfg.campaigns.testing_campaign_id;
    if (!id) throw new Error("testing_campaign_id missing in client.config.json");
    if (!/^\d+$/.test(String(id))) throw new Error("testing_campaign_id must be numeric");
  } else if (others[change.campaign]) {
    const extra = Object.keys(change).filter((k) => !k.startsWith("_") && k !== "campaign" && !OTHER_OPS.includes(k));
    if (extra.length) throw new Error(`"${change.campaign}" adjustments support ${OTHER_OPS.join(", ")} only (got ${extra.join(", ")})`);
    ({ id, name: label } = others[change.campaign]);
  } else {
    const have = ["testing", ...Object.keys(others)].join(", ");
    throw new Error(`unknown campaign "${change.campaign}" (have: ${have}; add others under adjust_other_campaigns in client.config.json)`);
  }
  const cid = google.customerId();

  const [camp, groups, kws, campNegs, agNegs] = await Promise.all([
    google.search(`SELECT campaign.id, campaign.name, campaign.status FROM campaign WHERE campaign.id = ${id}`),
    google.search(`SELECT ad_group.id, ad_group.name FROM ad_group WHERE campaign.id = ${id} AND ad_group.status != 'REMOVED'`),
    google.search(`SELECT ad_group.id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion
        WHERE campaign.id = ${id} AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE AND ad_group_criterion.status != 'REMOVED'`),
    google.search(`SELECT campaign_criterion.resource_name, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion
        WHERE campaign.id = ${id} AND campaign_criterion.type = 'KEYWORD' AND campaign_criterion.negative = TRUE`),
    google.search(`SELECT ad_group.id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion
        WHERE campaign.id = ${id} AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = TRUE AND ad_group_criterion.status != 'REMOVED'`),
  ]);
  if (!camp.length) throw new Error(`${label} campaign ${id} not found`);
  if (label !== "Testers" && camp[0].campaign.name !== label) throw new Error(`campaign ${id} is "${camp[0].campaign.name}", expected "${label}"`);

  const ops = [], summary = [], problems = [];
  const groupByName = new Map(groups.map((g) => [g.adGroup.name, g.adGroup.id]));

  // 1. campaign negatives to remove
  const removed = [];
  for (const n of change.remove_campaign_negatives || []) {
    const hit = campNegs.find((r) => norm(r.campaignCriterion.keyword.text) === norm(n.text) && r.campaignCriterion.keyword.matchType === n.match);
    if (!hit) continue;
    ops.push({ campaignCriterionOperation: { remove: hit.campaignCriterion.resourceName } });
    removed.push(`${n.match === "EXACT" ? `[${n.text}]` : `"${n.text}"`}`);
  }
  if (removed.length) summary.push(`remove ${removed.length} campaign negative(s): ${removed.join(", ")}`);

  // 2. keywords to add — a string is PHRASE, or { text, match } for another match type
  const fmt = (k) => (k.match === "EXACT" ? `[${k.text}]` : k.match === "PHRASE" ? `"${k.text}"` : k.text);
  for (const [name, terms] of Object.entries(change.add_keywords || {})) {
    const agId = groupByName.get(name);
    if (!agId) { problems.push(`ad group "${name}" not found in ${label}`); continue; }
    const have = new Set(kws.filter((k) => k.adGroup.id === agId)
      .map((k) => `${norm(k.adGroupCriterion.keyword.text)}|${k.adGroupCriterion.keyword.matchType}`));
    const add = terms.map((t) => (typeof t === "string" ? { text: t, match: "PHRASE" } : t))
      .filter((k) => !have.has(`${norm(k.text)}|${k.match}`));
    for (const k of add) {
      if (!["EXACT", "PHRASE", "BROAD"].includes(k.match)) { problems.push(`${name}: bad match type "${k.match}" for "${k.text}"`); continue; }
      ops.push({ adGroupCriterionOperation: { create: { adGroup: `customers/${cid}/adGroups/${agId}`, status: "ENABLED", keyword: { text: k.text, matchType: k.match } } } });
    }
    if (add.length) summary.push(`${name}: +${add.length} keyword(s): ${add.map(fmt).join(", ")}`);
  }

  // 3. ad-group negatives
  const agn = change.add_ad_group_negatives;
  if (agn) {
    for (const name of agn.except_ad_groups || []) if (!groupByName.has(name)) problems.push(`except_ad_groups: "${name}" not found`);
    for (const g of groups) {
      if ((agn.except_ad_groups || []).includes(g.adGroup.name)) continue;
      const have = new Set(agNegs.filter((k) => k.adGroup.id === g.adGroup.id)
        .map((k) => `${norm(k.adGroupCriterion.keyword.text)}|${k.adGroupCriterion.keyword.matchType}`));
      const add = agn.terms.filter((t) => !have.has(`${norm(t)}|${agn.match}`));
      for (const text of add) {
        ops.push({ adGroupCriterionOperation: { create: { adGroup: `customers/${cid}/adGroups/${g.adGroup.id}`, negative: true, keyword: { text, matchType: agn.match } } } });
      }
      if (add.length) summary.push(`${g.adGroup.name}: +${add.length} ad-group negative(s)`);
    }
  }

  // 4. new ad groups. Temp resource names (negative ids) let the ad group, its
  // keywords and its ads go in one atomic batch.
  let tmp = -1;
  for (const g of change.create_ad_groups || []) {
    if (groupByName.has(g.name)) { summary.push(`${g.name}: already exists, skipped`); continue; }
    problems.push(...adGroupProblems(g));
    const agRes = `customers/${cid}/adGroups/${tmp--}`;
    ops.push({ adGroupOperation: { create: { resourceName: agRes, campaign: `customers/${cid}/campaigns/${id}`, name: g.name, status: "ENABLED", type: "SEARCH_STANDARD" } } });
    for (const text of g.keywords) {
      ops.push({ adGroupCriterionOperation: { create: { adGroup: agRes, status: "ENABLED", keyword: { text, matchType: "PHRASE" } } } });
    }
    for (const text of g.ad_group_negatives || []) {
      ops.push({ adGroupCriterionOperation: { create: { adGroup: agRes, negative: true, keyword: { text, matchType: "PHRASE" } } } });
    }
    const variants = [["A", g.pages.proven, g.angles[0]], ["B", g.pages.challenger, g.angles[0]], ["C", g.pages.proven, g.angles[1]]];
    for (const [, url, angle] of variants) {
      ops.push({ adGroupAdOperation: { create: { adGroup: agRes, status: "ENABLED", ad: {
        finalUrls: [url],
        responsiveSearchAd: {
          headlines: [...angle.headlines.map((text) => ({ text })), ...(angle.pinned_h2 || []).map((text) => ({ text, pinnedField: "HEADLINE_2" }))],
          descriptions: angle.descriptions.map((text) => ({ text })),
          path1: g.paths[0],
          path2: g.paths[1],
        },
      } } } });
    }
    summary.push(`NEW ad group "${g.name}": ${g.keywords.length} phrase keyword(s), ${(g.ad_group_negatives || []).length} ad-group negative(s), ` +
      `3 RSAs (A ${g.pages.proven.replace(/^https?:\/\/[^/]+/, "")} · B ${g.pages.challenger.replace(/^https?:\/\/[^/]+/, "")})`);
  }

  return { campaign: camp[0].campaign, ops, summary, problems };
}

// RSA limits checked locally so a bad change file fails at plan, not mid-batch.
function adGroupProblems(g) {
  const out = [];
  const len = (t) => [...t].length;
  if (!g.keywords?.length) out.push(`${g.name}: no keywords`);
  if (!g.pages?.proven || !g.pages?.challenger) out.push(`${g.name}: pages.proven and pages.challenger are required`);
  if ((g.angles || []).length < 2) out.push(`${g.name}: needs 2 angles`);
  for (const p of g.paths || []) if (len(p) > 15) out.push(`${g.name}: path "${p}" > 15 chars`);
  (g.angles || []).forEach((a, i) => {
    const hs = [...a.headlines, ...(a.pinned_h2 || [])];
    if (hs.length < 3 || hs.length > 15) out.push(`${g.name} angle ${i + 1}: ${hs.length} headlines (3-15)`);
    if (new Set(hs.map(norm)).size !== hs.length) out.push(`${g.name} angle ${i + 1}: duplicate headline`);
    for (const h of hs) if (len(h) > 30) out.push(`${g.name} angle ${i + 1}: headline "${h}" > 30 chars`);
    if (a.descriptions.length < 2 || a.descriptions.length > 4) out.push(`${g.name} angle ${i + 1}: ${a.descriptions.length} descriptions (2-4)`);
    for (const d of a.descriptions) if (len(d) > 90) out.push(`${g.name} angle ${i + 1}: description > 90 chars: "${d}"`);
  });
  return out;
}

function partialErrors(json) {
  const out = [];
  for (const d of json?.partialFailureError?.details || []) for (const e of d.errors || []) {
    const idx = (e.location?.fieldPathElements || []).find((f) => f.fieldName === "mutate_operations")?.index;
    out.push({ operation: idx ?? null, message: e.message, trigger: e.trigger?.stringValue || null });
  }
  return out;
}

async function run(mode, file) {
  if (!file) return { files: listFiles() };
  const plan = await buildPlan(file);
  const base = { file, campaign: `${plan.campaign.name} (${plan.campaign.id}, ${plan.campaign.status})`, summary: plan.summary, operations: plan.ops.length, problems: plan.problems };
  if (mode === "plan" || plan.ops.length === 0) return { mode, ...base };
  if (mode === "apply") {
    const locked = gadsLocks.applyRefusal();
    if (locked) return { mode, ...base, refused: locked };
  }
  if (mode === "apply" && plan.problems.length) return { mode, ...base, refused: "Fix the problems first." };
  const json = await adsPost({ mutateOperations: plan.ops, partialFailure: true, validateOnly: mode !== "apply" });
  const errors = partialErrors(json).map((e) => ({ ...e, op: e.operation != null ? plan.ops[e.operation] : null }));
  const applied = mode === "apply" ? (json.mutateOperationResponses || []).filter((r) => r && Object.keys(r).length).length : 0;
  return { mode, ...base, errors, applied };
}

module.exports = { run };
