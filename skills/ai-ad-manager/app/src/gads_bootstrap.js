"use strict";

// One-time launch build for the Testers / Winners campaign pair.
// Reads clients/google-ads/testers_build.json and turns it into ONE googleAds:mutate
// batch: network + tracking + impression-share settings, budgets, the Placeholder
// pause, shared negative lists, campaign negatives, keywords and 3 RSAs per
// Testers ad group (A proven page + angle 1, B challenger page + angle 1,
// C proven page + angle 2).
//
// Guard rails (this is a setup tool, not the daily agent):
//  - touches ONLY the two campaign ids in client.config.json, and only ad groups
//    that belong to them (looked up live, by exact name);
//  - refuses to APPLY unless both campaigns are PAUSED — nothing here can change
//    live delivery — and unless both write locks are on (ACTUATOR_LIVE=true and
//    writes.enabled in client.config.json, see src/gads_locks.js);
//  - idempotent: existing keywords / ads (identical page + headlines + pins +
//    descriptions) /
//    negatives / list links are skipped, so a re-run only adds what is missing;
//  - `validate` sends the identical batch with validateOnly=true and
//    partialFailure=true, so Google reports every bad operation without writing.

const fs = require("fs");
const path = require("path");
const google = require("./google");
const gadsLocks = require("./gads_locks");

const ROOT = path.join(__dirname, "..");
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));

async function adsPost(body) {
  // google.post picks the transport (Graphed connection, or the service's own Google Ads keys).
  return google.post("googleAds:mutate", body);
}

const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();

async function liveState(ids) {
  const list = ids.join(",");
  const [camps, groups, kws, ads, negs, links, sets, agNegs] = await Promise.all([
    google.search(`SELECT campaign.id, campaign.name, campaign.status, campaign.campaign_budget,
        campaign.ai_max_setting.enable_ai_max FROM campaign WHERE campaign.id IN (${list})`),
    google.search(`SELECT campaign.id, ad_group.id, ad_group.name, ad_group.status FROM ad_group
        WHERE campaign.id IN (${list}) AND ad_group.status != 'REMOVED'`),
    google.search(`SELECT ad_group.id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type
        FROM ad_group_criterion WHERE campaign.id IN (${list}) AND ad_group_criterion.type = 'KEYWORD'
          AND ad_group_criterion.negative = FALSE AND ad_group_criterion.status != 'REMOVED'`),
    google.search(`SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines,
        ad_group_ad.ad.responsive_search_ad.descriptions
        FROM ad_group_ad WHERE campaign.id IN (${list}) AND ad_group_ad.status != 'REMOVED'`),
    google.search(`SELECT campaign.id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type
        FROM campaign_criterion WHERE campaign.id IN (${list}) AND campaign_criterion.type = 'KEYWORD'
          AND campaign_criterion.negative = TRUE`),
    google.search(`SELECT campaign.id, shared_set.id, shared_set.name FROM campaign_shared_set
        WHERE campaign.id IN (${list}) AND campaign_shared_set.status = 'ENABLED'`),
    google.search(`SELECT shared_set.id, shared_set.name, shared_set.type FROM shared_set
        WHERE shared_set.status = 'ENABLED' AND shared_set.type = 'NEGATIVE_KEYWORDS'`),
    google.search(`SELECT ad_group.id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type
        FROM ad_group_criterion WHERE campaign.id IN (${list}) AND ad_group_criterion.type = 'KEYWORD'
          AND ad_group_criterion.negative = TRUE AND ad_group_criterion.status != 'REMOVED'`),
  ]);
  return { camps, groups, kws, ads, negs, links, sets, agNegs };
}

async function buildPlan() {
  const cfg = readJson(process.env.GOOGLE_ADS_CONFIG_PATH || "clients/google-ads/client.config.json");
  const build = readJson("clients/google-ads/testers_build.json");
  const cid = google.customerId();
  const ids = { testing: cfg.campaigns.testing_campaign_id, winners: cfg.campaigns.winners_campaign_id };
  if (!ids.testing || !ids.winners) throw new Error("Set both campaign ids in client.config.json first.");
  const st = await liveState([ids.testing, ids.winners]);

  const ops = [];
  const summary = [];
  const problems = [];
  const add = (label, op) => { ops.push(op); summary.push(label); };
  const campRes = (id) => `customers/${cid}/campaigns/${id}`;

  for (const role of ["testing", "winners"]) {
    const id = ids[role];
    const live = st.camps.find((r) => r.campaign.id === id);
    if (!live) { problems.push(`${role} campaign ${id} not found`); continue; }
    const spec = build.campaigns[role];
    const tis = spec.target_impression_share;
    const mask = [
      "network_settings.target_google_search", "network_settings.target_search_network",
      "network_settings.target_content_network", "tracking_url_template",
      "target_impression_share.location", "target_impression_share.location_fraction_micros",
      "target_impression_share.cpc_bid_ceiling_micros",
    ];
    const update = {
      resourceName: campRes(id),
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false },
      trackingUrlTemplate: spec.tracking_url_template,
      targetImpressionShare: {
        location: tis.location,
        locationFractionMicros: String(Math.round(tis.fraction * 1e6)),
        cpcBidCeilingMicros: String(Math.round(tis.cpc_ceiling * 1e6)),
      },
    };
    if (live.campaign.aiMaxSetting?.enableAiMax) {
      update.aiMaxSetting = { enableAiMax: false };
      mask.push("ai_max_setting.enable_ai_max");
    }
    add(`${live.campaign.name}: Search only, fixed tracking template, ${tis.location} ${tis.fraction * 100}% @ max $${tis.cpc_ceiling} CPC${update.aiMaxSetting ? ", AI Max OFF" : ""}`,
      { campaignOperation: { update, updateMask: mask.join(",") } });
    add(`${live.campaign.name}: daily budget $${spec.daily_budget}`, {
      campaignBudgetOperation: {
        update: { resourceName: live.campaign.campaignBudget, amountMicros: String(Math.round(spec.daily_budget * 1e6)) },
        updateMask: "amount_micros",
      },
    });
    for (const name of spec.pause_ad_groups || []) {
      const g = st.groups.find((r) => r.campaign.id === id && r.adGroup.name === name);
      if (g && g.adGroup.status === "ENABLED") {
        add(`${live.campaign.name}: pause ad group "${name}"`, {
          adGroupOperation: { update: { resourceName: `customers/${cid}/adGroups/${g.adGroup.id}`, status: "PAUSED" }, updateMask: "status" },
        });
      }
    }
    // shared negative lists
    for (const listName of build.shared_negative_lists) {
      const set = st.sets.find((s) => s.sharedSet.name === listName);
      if (!set) { problems.push(`shared list "${listName}" not found`); continue; }
      if (st.links.some((l) => l.campaign.id === id && l.sharedSet.id === set.sharedSet.id)) continue;
      add(`${live.campaign.name}: attach list "${listName}"`, {
        campaignSharedSetOperation: { create: { campaign: campRes(id), sharedSet: `customers/${cid}/sharedSets/${set.sharedSet.id}` } },
      });
    }
    // campaign negatives
    const have = new Set(st.negs.filter((n) => n.campaign.id === id)
      .map((n) => `${norm(n.campaignCriterion.keyword.text)}|${n.campaignCriterion.keyword.matchType}`));
    const wanted = [
      ...build.negatives.phrase_both.map((t) => [t, "PHRASE"]),
      ...(role === "testing" ? build.negatives.exact_testers_only.map((t) => [t, "EXACT"]) : []),
      ...(role === "winners" ? (build.negatives.phrase_winners_only || []).map((t) => [t, "PHRASE"]) : []),
    ];
    let negCount = 0;
    for (const [text, matchType] of wanted) {
      if (have.has(`${norm(text)}|${matchType}`)) continue;
      negCount++;
      ops.push({ campaignCriterionOperation: { create: { campaign: campRes(id), negative: true, keyword: { text, matchType } } } });
    }
    if (negCount) summary.push(`${live.campaign.name}: ${negCount} campaign negatives`);
  }

  // Testers ad groups: keywords + 3 RSAs
  for (const g of build.ad_groups) {
    const live = st.groups.find((r) => r.campaign.id === ids.testing && r.adGroup.name === g.name);
    if (!live) { problems.push(`Testers ad group "${g.name}" not found (names must match exactly)`); continue; }
    const agRes = `customers/${cid}/adGroups/${live.adGroup.id}`;
    const haveKw = new Set(st.kws.filter((k) => k.adGroup.id === live.adGroup.id).map((k) => norm(k.adGroupCriterion.keyword.text)));
    const newKws = g.keywords.filter((k) => !haveKw.has(norm(k)));
    for (const text of newKws) {
      ops.push({ adGroupCriterionOperation: { create: { adGroup: agRes, status: "ENABLED", keyword: { text, matchType: "PHRASE" } } } });
    }
    // Ad-group phrase negatives (terms that are another Testers group's own queries).
    const agSpec = build.negatives.phrase_testers_ad_groups;
    if (agSpec && !(agSpec.except_ad_groups || []).includes(g.name)) {
      const haveNeg = new Set(st.agNegs.filter((k) => k.adGroup.id === live.adGroup.id)
        .map((k) => `${norm(k.adGroupCriterion.keyword.text)}|${k.adGroupCriterion.keyword.matchType}`));
      for (const text of agSpec.terms.filter((t) => !haveNeg.has(`${norm(t)}|PHRASE`))) {
        ops.push({ adGroupCriterionOperation: { create: { adGroup: agRes, negative: true, keyword: { text, matchType: "PHRASE" } } } });
      }
    }
    const variants = [
      ["A", g.pages.proven, g.angles[0]],
      ["B", g.pages.challenger, g.angles[0]],
      ["C", g.pages.proven, g.angles[1]],
    ];
    const liveAds = st.ads.filter((a) => a.adGroup.id === live.adGroup.id);
    // Identity = the WHOLE ad (page + every headline with its pin + every
    // description), so a copy change replaces the ad, not just a page change.
    const adKey = (url, headlines, descriptions) => [
      url,
      headlines.map((h) => `${norm(h.text)}@${h.pinnedField || "-"}`).sort().join("~"),
      descriptions.map((d) => norm(d.text)).sort().join("~"),
    ].join("|");
    const wantedHeadlines = (angle) => [
      ...angle.headlines.map((text) => ({ text })),
      ...(angle.pinned_h2 || []).map((text) => ({ text, pinnedField: "HEADLINE_2" })),
    ];
    const liveKey = (a) => adKey((a.adGroupAd.ad.finalUrls || [])[0],
      a.adGroupAd.ad.responsiveSearchAd?.headlines || [], a.adGroupAd.ad.responsiveSearchAd?.descriptions || []);
    const haveAd = new Set(liveAds.map(liveKey));
    const wantKey = (url, angle) => adKey(url, wantedHeadlines(angle), angle.descriptions.map((text) => ({ text })));
    const wantedKeys = new Set(variants.map(([, url, angle]) => wantKey(url, angle)));
    // Replace ads that are no longer in the build (pages / copy changed). Only
    // ever runs while the campaigns are PAUSED (apply refuses otherwise), so no
    // live ad with history is removed.
    const stale = liveAds.filter((a) => !wantedKeys.has(liveKey(a)));
    for (const a of stale) {
      ops.push({ adGroupAdOperation: { remove: `customers/${cid}/adGroupAds/${live.adGroup.id}~${a.adGroupAd.ad.id}` } });
    }
    const newAds = [];
    for (const [tag, url, angle] of variants) {
      if (haveAd.has(wantKey(url, angle))) continue;
      newAds.push(tag);
      ops.push({
        adGroupAdOperation: {
          create: {
            adGroup: agRes,
            status: "ENABLED",
            ad: {
              finalUrls: [url],
              responsiveSearchAd: {
                // Unpinned message headlines first, then the brand headlines pinned
                // to position 2 so the brand name shows on every impression.
                headlines: wantedHeadlines(angle).slice(0, 15),
                descriptions: angle.descriptions.slice(0, 4).map((text) => ({ text })),
                path1: g.paths[0],
                path2: g.paths[1],
              },
            },
          },
        },
      });
    }
    if (newKws.length || newAds.length || stale.length) {
      summary.push(`Testers / ${g.name}: ${newKws.length} phrase keyword(s), ads ${newAds.join("+") || "none"}${stale.length ? `, replaces ${stale.length} old ad(s)` : ""} ` +
        `(A ${g.pages.proven.replace(/^https?:\/\/[^/]+/, "")} · B ${g.pages.challenger.replace(/^https?:\/\/[^/]+/, "")})`);
    }
  }

  const statuses = Object.fromEntries(st.camps.map((r) => [r.campaign.name, r.campaign.status]));
  return { ops, summary, problems, statuses, allPaused: st.camps.length === 2 && st.camps.every((r) => r.campaign.status === "PAUSED") };
}

function partialErrors(json) {
  const details = json?.partialFailureError?.details || [];
  const out = [];
  for (const d of details) for (const e of d.errors || []) {
    const idx = (e.location?.fieldPathElements || []).find((f) => f.fieldName === "mutate_operations")?.index;
    out.push({ operation: idx ?? null, message: e.message, trigger: e.trigger?.stringValue || null });
  }
  return out;
}

async function run(mode) {
  const plan = await buildPlan();
  const base = { summary: plan.summary, operations: plan.ops.length, problems: plan.problems, statuses: plan.statuses };
  if (mode === "plan" || plan.ops.length === 0) return { mode, ...base };
  if (mode === "apply") {
    const locked = gadsLocks.applyRefusal();
    if (locked) return { mode, ...base, refused: locked };
  }
  if (mode === "apply" && !plan.allPaused) {
    return { mode, ...base, refused: "Both campaigns must be PAUSED to apply the launch build." };
  }
  const json = await adsPost({ mutateOperations: plan.ops, partialFailure: true, validateOnly: mode !== "apply" });
  const errors = partialErrors(json).map((e) => ({ ...e, op: e.operation != null ? plan.ops[e.operation] : null }));
  const applied = mode === "apply" ? (json.mutateOperationResponses || []).filter((r) => r && Object.keys(r).length).length : 0;
  return { mode, ...base, errors, applied };
}

module.exports = { run };
