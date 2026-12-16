"use strict";

// Read-only setup checklist for the Google Ads agent (Graphed google-ads plugin).
// Answers "what still has to happen before live management can be turned on?"
// straight from the live account, so the dashboard never shows a stale to-do
// list. Nothing here writes: every call is a GAQL search.
//
// The agent itself cannot create campaigns (the kit forbids it), so the two
// campaigns are created by a human in the Ads UI and checked here against this
// structure:
//   - Search only (no Display, no search partners), US + CA
//   - bids/optimizes to the ACCOUNT conversion goals (e.g. QUALIFIED_LEAD +
//     CONVERTED_LEAD from the CRM), same as every other Search campaign — so the
//     warehouse `conversions` the promotion bar reads are directly comparable
//     with the account's other non-brand campaigns
//   - shares the account's non-brand negative keyword lists
//     (client.config.json setup.recommended_negative_lists)
//   - Testers + Winners budgets sum to <= budget.max_total_daily_budget

const fs = require("fs");
const path = require("path");
const google = require("./google");

const CONFIG_PATH = path.join(
  __dirname,
  "..",
  process.env.GOOGLE_ADS_CONFIG_PATH || "clients/google-ads/client.config.json"
);

const QUALIFIED_ACTION = process.env.GOOGLE_ADS_QUALIFIED_ACTION || readPrimaryAction() || "Sign up";
const GEO = { "2840": "United States", "2124": "Canada" };
// Shared negative lists, per account (client.config.json `setup`):
//   recommended_negative_lists: lists Testers / Winners should carry (the
//     account's general non-brand negatives).
//   avoid_negative_lists: lists that must NOT be attached because broad or
//     phrase negatives in them would block researched Testers themes (check the
//     list contents before adding one). Brand-campaign lists do not belong here
//     either; Testers / Winners negate the brand outright instead.
function setupLists(cfg) {
  const s = (cfg && cfg.setup) || {};
  return {
    recommended: Array.isArray(s.recommended_negative_lists) ? s.recommended_negative_lists : [],
    avoid: Array.isArray(s.avoid_negative_lists) ? s.avoid_negative_lists : [],
  };
}
function readPrimaryAction() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return (cfg.signals && cfg.signals.primary_action) || null;
  } catch { return null; }
}

// Mirrors google-ads/core/google-ads/signals.ts landingPageAllowed().
function pageKey(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "") || "/"}`.toLowerCase();
  } catch { return null; }
}
function landingPageAllowed(cfg, url) {
  const lp = cfg.landing_pages || { allowed: [], banned_paths: [] };
  const key = pageKey(url);
  if (!key) return false;
  const p = key.slice(key.indexOf("/"));
  if ((lp.banned_paths || []).some((b) => p === b.toLowerCase() || p.startsWith(`${b.toLowerCase()}/`))) return false;
  if (!(lp.allowed || []).length) return true;
  return lp.allowed.some((a) => pageKey(a.url) === key);
}

function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
}

async function safe(label, fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: `${label}: ${err.message}` };
  }
}

function check(id, label, status, detail, fix) {
  return { id, label, status, detail: detail || null, fix: fix || null }; // status: pass|fail|warn|todo
}

async function findCampaigns(cfg) {
  const ids = [cfg.campaigns.testing_campaign_id, cfg.campaigns.winners_campaign_id].filter(Boolean);
  const names = [cfg.campaigns.testing_campaign_name, cfg.campaigns.winners_campaign_name];
  const where = ids.length
    ? `campaign.id IN (${ids.map((x) => x.replace(/\D/g, "")).join(",")})` // GAQL has no OR / parentheses
    : names.filter(Boolean).length
      ? `campaign.name IN (${names.filter(Boolean).map((n) => `'${String(n).replace(/['\\]/g, "")}'`).join(",")})`
      : "campaign.id = 0";
  const rows = await google.search(
    `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
            campaign.bidding_strategy_type, campaign.network_settings.target_google_search,
            campaign.network_settings.target_search_network, campaign.network_settings.target_content_network,
            campaign.tracking_url_template, campaign.final_url_suffix,
            campaign_budget.amount_micros, campaign_budget.explicitly_shared
     FROM campaign WHERE campaign.status != 'REMOVED' AND ${where}`
  );
  const byRole = {};
  for (const r of rows) {
    const c = r.campaign;
    const role =
      c.id === cfg.campaigns.testing_campaign_id || c.name === names[0] ? "testing"
      : c.id === cfg.campaigns.winners_campaign_id || c.name === names[1] ? "winners"
      : null;
    if (role && !byRole[role]) {
      byRole[role] = {
        id: c.id,
        name: c.name,
        status: c.status,
        channel: c.advertisingChannelType,
        bidding: c.biddingStrategyType,
        searchPartners: Boolean(c.networkSettings?.targetSearchNetwork),
        display: Boolean(c.networkSettings?.targetContentNetwork),
        trackingTemplate: c.trackingUrlTemplate || null,
        finalUrlSuffix: c.finalUrlSuffix || null,
        dailyBudget: r.campaignBudget?.amountMicros ? Number(r.campaignBudget.amountMicros) / 1e6 : null,
        sharedBudget: Boolean(r.campaignBudget?.explicitlyShared),
      };
    }
  }
  return byRole;
}

async function conversionActions() {
  const rows = await google.search(
    `SELECT conversion_action.id, conversion_action.name, conversion_action.status,
            conversion_action.category, conversion_action.type, conversion_action.origin,
            conversion_action.primary_for_goal
     FROM conversion_action WHERE conversion_action.status = 'ENABLED'`
  );
  const volume = await google
    .search(
      `SELECT segments.conversion_action_name, metrics.all_conversions
       FROM customer WHERE segments.date DURING LAST_30_DAYS`
    )
    .catch(() => []);
  const vol = {};
  for (const v of volume) vol[v.segments?.conversionActionName] = Number(v.metrics?.allConversions || 0);
  return rows.map((r) => ({
    id: r.conversionAction.id,
    name: r.conversionAction.name,
    category: r.conversionAction.category,
    type: r.conversionAction.type,
    origin: r.conversionAction.origin,
    primaryForGoal: Boolean(r.conversionAction.primaryForGoal),
    allConversions30d: vol[r.conversionAction.name] ?? 0,
  }));
}

async function campaignDetail(ids) {
  const list = ids.join(",");
  const [geo, goals, customGoals, lists, groups, keywords, campaignNegatives, ads] = await Promise.all([
    safe("geo", () => google.search(
      `SELECT campaign.id, campaign_criterion.location.geo_target_constant, campaign_criterion.negative
       FROM campaign_criterion WHERE campaign_criterion.type = 'LOCATION' AND campaign.id IN (${list})`)),
    safe("goal config", () => google.search(
      `SELECT conversion_goal_campaign_config.campaign, conversion_goal_campaign_config.goal_config_level,
              conversion_goal_campaign_config.custom_conversion_goal
       FROM conversion_goal_campaign_config WHERE campaign.id IN (${list})`)),
    safe("custom goals", () => google.search(
      `SELECT custom_conversion_goal.resource_name, custom_conversion_goal.name,
              custom_conversion_goal.conversion_actions, custom_conversion_goal.status
       FROM custom_conversion_goal`)),
    safe("shared lists", () => google.search(
      `SELECT campaign.id, shared_set.name, shared_set.type, campaign_shared_set.status
       FROM campaign_shared_set WHERE campaign.id IN (${list}) AND campaign_shared_set.status = 'ENABLED'`)),
    safe("ad groups", () => google.search(
      `SELECT campaign.id, ad_group.id, ad_group.name, ad_group.status FROM ad_group
       WHERE campaign.id IN (${list}) AND ad_group.status != 'REMOVED'`)),
    safe("keywords", () => google.search(
      `SELECT campaign.id, ad_group.id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type,
              ad_group_criterion.negative, ad_group_criterion.status
       FROM ad_group_criterion WHERE ad_group_criterion.type = 'KEYWORD' AND campaign.id IN (${list})
         AND ad_group_criterion.status != 'REMOVED'`)),
    safe("campaign negatives", () => google.search(
      `SELECT campaign.id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type
       FROM campaign_criterion WHERE campaign_criterion.type = 'KEYWORD' AND campaign_criterion.negative = TRUE
         AND campaign.id IN (${list})`)),
    safe("ads", () => google.search(
      `SELECT campaign.id, ad_group_ad.ad.id, ad_group_ad.status, ad_group_ad.ad.final_urls,
              ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status
       FROM ad_group_ad WHERE campaign.id IN (${list}) AND ad_group_ad.status != 'REMOVED'`)),
  ]);
  return { geo, goals, customGoals, lists, groups, keywords, campaignNegatives, ads };
}

function rowsFor(result, id) {
  if (!result.ok) return null;
  return result.value.filter((r) => String(r.campaign?.id || "") === String(id) ||
    String(r.conversionGoalCampaignConfig?.campaign || "").endsWith(`/campaigns/${id}`));
}

async function setupStatus() {
  const cfg = loadConfig();
  const checks = [];
  const out = { qualifiedAction: QUALIFIED_ACTION, campaigns: {}, conversionAction: null, checks, errors: [] };

  const connector = await safe("verify", () => google.verify());
  if (!connector.ok || !connector.value.ok) {
    checks.push(check("ads_api", "Google Ads API reachable", "fail",
      connector.ok ? connector.value.error : connector.error, "Check GOOGLE_ADS_* secrets on the web service."));
    return out;
  }
  checks.push(check("ads_api", "Google Ads API reachable", "pass",
    `${connector.value.account.name} (${connector.value.account.id}) via ${connector.value.apiVersion}`));

  // --- conversion action ---------------------------------------------------
  const actions = await safe("conversion actions", conversionActions);
  let action = null;
  if (actions.ok) {
    action = actions.value.find((a) => a.name.toLowerCase() === QUALIFIED_ACTION.toLowerCase()) || null;
    out.conversionActions = actions.value
      .filter((a) => a.allConversions30d > 0 || a.primaryForGoal)
      .sort((a, b) => b.allConversions30d - a.allConversions30d);
    out.conversionAction = action;
    checks.push(action
      ? check("conv_action", `"${QUALIFIED_ACTION}" conversion action exists`, "pass",
          `id ${action.id} · ${action.category} · ${action.origin} · ${action.allConversions30d.toFixed(1)} conv last 30d (all campaigns)`)
      : check("conv_action", `"${QUALIFIED_ACTION}" conversion action exists`, "fail",
          "No enabled conversion action with that exact name.", "Confirm the action name in Goals → Conversions."));
    const fbName = (cfg.signals && cfg.signals.fallback_action) || "";
    const fb = fbName ? actions.value.find((a) => a.name.toLowerCase() === fbName.toLowerCase()) : null;
    if (fbName) checks.push(fb
      ? check("conv_fallback", `"${fbName}" fallback action exists`, "pass",
          `id ${fb.id} · ${fb.category} · ${fb.allConversions30d.toFixed(1)} conv last 30d — counted per term via all_conversions, never bid on`)
      : check("conv_fallback", `"${fbName}" fallback action exists`, "warn", "Not found — the PLG fallback will never fire.", "Fix signals.fallback_action in client.config.json."));
  } else out.errors.push(actions.error);

  // Account-level conversion goals (Testers/Winners use ACCOUNT goals unless
  // signals.testing_actions gives Testers a campaign goal). The warehouse `conversions` the promotion bar reads
  // = every PRIMARY action in these biddable categories.
  const acct = await safe("account goals", () => google.search(
    `SELECT customer_conversion_goal.category, customer_conversion_goal.origin, customer_conversion_goal.biddable
     FROM customer_conversion_goal WHERE customer_conversion_goal.biddable = TRUE`));
  if (acct.ok) {
    const cats = acct.value.map((r) => `${r.customerConversionGoal.category}/${r.customerConversionGoal.origin}`);
    const counted = (out.conversionActions || []).filter((a) => a.primaryForGoal &&
      acct.value.some((r) => r.customerConversionGoal.category === a.category && r.customerConversionGoal.origin === a.origin));
    out.accountGoals = { categories: cats, countedActions: counted.map((a) => ({ name: a.name, category: a.category, conv30d: a.allConversions30d })) };
    checks.push(check("account_goals", "Account conversion goals (what Testers/Winners bid on and are judged by)", "pass",
      `${cats.join(", ")} → counts: ${counted.map((a) => `${a.name} (${a.allConversions30d.toFixed(1)}/30d)`).join(", ") || "none"}`));
  } else out.errors.push(acct.error);

  // Probe: the PLG fallback reads search_term_view segmented by conversion action
  // (google-ads/core/google-ads/signals.ts). Run the same query shape, read-only,
  // on the Brand campaign so a GAQL/field problem shows up before launch.
  const probeId = String(cfg.campaigns.testing_campaign_id || cfg.campaigns.brand_protection_campaign_id || "").replace(/\D/g, "");
  if (probeId) {
    const probe = await safe("signals probe", () => google.search(
      `SELECT search_term_view.search_term, ad_group.id, segments.conversion_action_name, metrics.all_conversions
       FROM search_term_view WHERE campaign.id = ${probeId} AND segments.date DURING LAST_30_DAYS AND metrics.all_conversions > 0`));
    if (probe.ok) {
      const byAction = {};
      for (const r of probe.value) {
        const a = r.segments?.conversionActionName || "?";
        byAction[a] = (byAction[a] || 0) + Number(r.metrics?.allConversions || 0);
      }
      checks.push(check("signals_probe", "Per-action search-term signals readable (PLG fallback)", "pass",
        `campaign ${probeId}: ${probe.value.length} term×action rows · ` +
          Object.entries(byAction).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(" · ")));
    } else {
      checks.push(check("signals_probe", "Per-action search-term signals readable (PLG fallback)", "fail", probe.error,
        "The fallback cannot see PLG signups per term — fix the GAQL in signals.ts."));
    }
  }

  // --- campaigns -----------------------------------------------------------
  const found = await safe("campaigns", () => findCampaigns(cfg));
  if (!found.ok) { out.errors.push(found.error); return out; }
  out.campaigns = found.value;
  const roles = [
    ["testing", cfg.campaigns.testing_campaign_name, cfg.campaigns.testing_campaign_id],
    ["winners", cfg.campaigns.winners_campaign_name, cfg.campaigns.winners_campaign_id],
  ];
  for (const [role, name, configuredId] of roles) {
    const c = found.value[role];
    if (!c) {
      checks.push(check(`${role}_exists`, `"${name}" campaign exists`, "todo",
        "Not found in the account.", `Create it in Google Ads (Search, US + CA, see the setup notes), then I'll put its id in client.config.json.`));
      continue;
    }
    checks.push(check(`${role}_exists`, `"${name}" campaign exists`, "pass", `id ${c.id} · ${c.status}`));
    checks.push(check(`${role}_id`, `${name}: id set in client.config.json`, configuredId === c.id ? "pass" : "todo",
      configuredId ? `configured ${configuredId}, live ${c.id}` : `live id ${c.id}`,
      configuredId === c.id ? null : `Set campaigns.${role}_campaign_id = "${c.id}".`));
    checks.push(check(`${role}_channel`, `${name}: Search only`, c.channel === "SEARCH" && !c.display && !c.searchPartners ? "pass" : "fail",
      `channel ${c.channel} · display ${c.display ? "ON" : "off"} · search partners ${c.searchPartners ? "ON" : "off"}`,
      "Search network only: turn off Display and Search Partners."));
    checks.push(check(`${role}_budget_own`, `${name}: own (unshared) budget`, c.sharedBudget ? "fail" : "pass",
      c.dailyBudget != null ? `$${c.dailyBudget.toFixed(0)}/day${c.sharedBudget ? " (SHARED)" : ""}` : null,
      "Give it its own budget — the agent rebalances Testers/Winners budgets and must never move a shared one."));
    checks.push(check(`${role}_tracking`, `${name}: tracking template / URL suffix`,
      c.trackingTemplate || c.finalUrlSuffix ? "pass" : "warn",
      c.trackingTemplate || c.finalUrlSuffix || "none at campaign level (fine if the account-level template applies)",
      "Match your main non-brand campaign's URL options so the CRM keeps kw/cpn + GCLID attribution."));
  }
  const t = found.value.testing, w = found.value.winners;
  const combined = (t?.dailyBudget || 0) + (w?.dailyBudget || 0);
  if (t || w) {
    checks.push(check("budget_cap", `Testers + Winners budgets ≤ $${cfg.budget.max_total_daily_budget}/day`,
      combined <= cfg.budget.max_total_daily_budget + 1e-6 ? "pass" : "fail", `$${combined.toFixed(0)}/day combined`,
      "Lower the budgets — the agent can rebalance under the cap but never raise it."));
  }

  const ids = [t?.id, w?.id].filter(Boolean);
  if (ids.length) {
    const d = await campaignDetail(ids);
    for (const k of Object.keys(d)) if (!d[k].ok) out.errors.push(d[k].error);
    for (const [role, name] of roles) {
      const c = found.value[role];
      if (!c) continue;
      // geo
      const geo = rowsFor(d.geo, c.id);
      if (geo) {
        const targeted = geo.filter((r) => !r.campaignCriterion?.negative)
          .map((r) => String(r.campaignCriterion?.location?.geoTargetConstant || "").split("/").pop());
        const ok = targeted.includes("2840") && targeted.includes("2124");
        checks.push(check(`${role}_geo`, `${name}: targets US + CA`, ok ? "pass" : "fail",
          targeted.map((g) => GEO[g] || g).join(", ") || "no location targets (= all countries)",
          "Locations: United States + Canada, 'Presence' (people in or regularly in)."));
      }
      // conversion goal: Winners must use the account-level goals; Testers uses a
      // campaign goal when signals.testing_actions is set (e.g. a sign-up + a demo
      // thank-you page, for early signal while CRM conversions are still at 0).
      const goal = rowsFor(d.goals, c.id);
      if (goal) {
        const level = goal[0]?.conversionGoalCampaignConfig?.goalConfigLevel || "unknown";
        const testingActs = (cfg.signals && cfg.signals.testing_actions) || [];
        const want = role === "testing" && testingActs.length ? "CAMPAIGN" : "CUSTOMER";
        checks.push(check(`${role}_goal`,
          want === "CAMPAIGN" ? `${name}: uses its campaign goal (${testingActs.join(" + ")})` : `${name}: uses account conversion goals`,
          level === want ? "pass" : "fail",
          `goal level ${level}`,
          level === want ? null : want === "CAMPAIGN"
            ? `Campaign settings → Goals → campaign-specific: ${testingActs.join(", ")}. Or clear signals.testing_actions in client.config.json.`
            : 'Campaign settings → Goals → "Use account-level goals". The Winners bar assumes account-goal conversions.'));
      }
      // shared negative lists
      const lists = rowsFor(d.lists, c.id);
      if (lists) {
        const have = lists.filter((r) => r.sharedSet?.type === "NEGATIVE_KEYWORDS").map((r) => r.sharedSet.name);
        const { recommended, avoid } = setupLists(cfg);
        const missing = recommended.filter((l) => !have.includes(l));
        const bad = avoid.filter((l) => have.includes(l));
        checks.push(check(`${role}_lists`, `${name}: shared negative lists attached`,
          bad.length ? "fail" : missing.length ? "todo" : "pass",
          have.length ? have.join(", ") : "none attached",
          [missing.length ? `Attach: ${missing.join(", ")}.` : "",
           bad.length ? `Detach: ${bad.join(", ")} (they block researched Testers themes).` : ""].filter(Boolean).join(" ") || null));
      }
      const negs = rowsFor(d.campaignNegatives, c.id);
      if (negs) {
        const texts = negs.map((r) => String(r.campaignCriterion?.keyword?.text || "").toLowerCase());
        const need = [...(cfg.promotion.brand_terms || []).slice(0, 1), ...(cfg.promotion.competitor_names || [])];
        const missingNeg = need.filter((n) => !texts.some((t) => t === n || t.includes(n)));
        checks.push(check(`${role}_negatives`, `${name}: brand + competitor negatives`, missingNeg.length ? "todo" : "pass",
          `${negs.length} campaign-level negative(s)`,
          missingNeg.length ? `Add PHRASE negatives: ${missingNeg.join(", ")} (brand and Competitors campaigns own those queries).` : null));
      }
      const adRows = rowsFor(d.ads, c.id) || [];
      const offList = adRows
        .map((r) => (r.adGroupAd?.ad?.finalUrls || [])[0])
        .filter((u) => u && !landingPageAllowed(cfg, u));
      if (adRows.length) {
        const byStatus = {};
        for (const r of adRows) {
          const k = `${r.adGroupAd?.policySummary?.approvalStatus || "?"}/${r.adGroupAd?.policySummary?.reviewStatus || "?"}`;
          byStatus[k] = (byStatus[k] || 0) + 1;
        }
        const disapproved = adRows.filter((r) => ["DISAPPROVED", "AREA_OF_INTEREST_ONLY"].includes(r.adGroupAd?.policySummary?.approvalStatus)).length;
        const pending = adRows.filter((r) => r.adGroupAd?.policySummary?.reviewStatus !== "REVIEWED").length;
        checks.push(check(`${role}_policy`, `${name}: ads approved by Google`, disapproved ? "fail" : pending ? "warn" : "pass",
          Object.entries(byStatus).map(([k, v]) => `${k} ×${v}`).join(" · "),
          disapproved ? "Open Ads → Policy details for the disapproved ads." : pending ? "Under review — usually clears within a business day of enabling." : null));
        checks.push(check(`${role}_landing`, `${name}: ads land on allowlisted pages`, offList.length ? "fail" : "pass",
          offList.length ? `off-list: ${[...new Set(offList)].join(", ")}` : `${adRows.length} ad(s) checked`,
          offList.length ? "Point each ad group at its intent page from landing_pages.allowed (see SETUP.md)." : null));
      }
      const kws = rowsFor(d.keywords, c.id) || [];
      const positives = kws.filter((r) => !r.adGroupCriterion?.negative);
      const negatives = kws.filter((r) => r.adGroupCriterion?.negative);
      const groups = rowsFor(d.groups, c.id) || [];
      const ads = rowsFor(d.ads, c.id) || [];
      if (role === "testing") {
        checks.push(check("testing_keywords", `${name}: seeded with Testing keywords`, positives.length ? "pass" : "todo",
          `${groups.length} ad group(s) · ${positives.length} keyword(s) · ${ads.length} ad(s)`,
          positives.length ? null : "Seed the approved list (npm run job:google-ads-seed -- --terms \"…\" --apply) once live writes are on, or add it by hand."));
      } else {
        checks.push(check("winners_empty_ok", `${name}: ready for promotions`, "pass",
          `${groups.length} ad group(s) · ${positives.length} keyword(s) — the agent creates one EXACT ad group per promoted term`));
      }
      out.campaigns[role].counts = { adGroups: groups.length, positives: positives.length, negatives: negatives.length, ads: ads.length };
    }
  }

  checks.push(check("writes", "Live writes enabled (writes.enabled in client.config.json)", cfg.writes.enabled ? "pass" : "todo",
    cfg.writes.enabled ? "LIVE — mutates apply" : "OFF — every mutate is validateOnly",
    cfg.writes.enabled ? null : "Flip to true only after every item above passes."));
  return out;
}

module.exports = { setupStatus, QUALIFIED_ACTION };
