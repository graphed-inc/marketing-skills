"use strict";

// ===========================================================================
// PAUSE ENGINE — the decision layer that keeps the ad account from silting up.
//
// WHY THIS EXISTS. When ads launch faster than they are retired, Meta's delivery
// concentrates on a handful and the MEDIAN active ad gets almost no impressions.
// Nothing is being tested; everything is being starved. Winners can't scale and
// new ads can't get a fair read. This engine retires the losers so the survivors
// get real delivery.
//
// THE LOAD-BEARING CONSTRAINT: CTR DOES NOT PREDICT CONVERSION.
// A low-CTR ad can be the account's best cost-per-conversion, and a high-CTR ad
// can drive many clicks and zero conversions. A CTR-only pauser would delete the
// best performer and protect a dud. Hence the absolute conversion guardrail
// below: CTR selects candidates, conversions veto. Do not "simplify" that away.
//
// CALIBRATION (all thresholds are dials, env-overridable; defaults; tune per account):
//   - provenCac: cost per conversion of concepts with 2+ conversions — the
//     honest bar (the blended figure includes all the waste).
//   - conceptSpendLimit: spend a concept may burn with zero conversions. Aim for
//     2-3x provenCac. Lower fires earlier and retires concepts more aggressively.
//   - Anchoring on the blended cost/conversion and tripling it tends to give a
//     rule that never fires: waste is usually a long tail of small duds, not a
//     few big losers, which is why the peer-CTR rule and the active-ad cap do the
//     real work.
//   Every guardrail is a zero vs non-zero conversion test, so a double-counted
//   conversion (see conversions.js) changes the CAC figures but not which ads pause.
// ===========================================================================

const { query } = require("./warehouse");
const meta = require("./meta");
const db = require("./db");

const sources = require("./sources");
const META = sources.META;

// First day of paid Meta delivery — Graph has nothing before this, so it is the
// natural "since launch" anchor for concept-level rollups.
const LAUNCH_DATE = sources.META_LAUNCH_DATE;

// The ONLY conversion that counts: the Meta conversion set in clients/sources.json.
// Click AND view-through. Shared with channels.js via
// conversions.js so the two can no longer drift.
const { THANKYOU_IN } = require("./conversions");

function num(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

// --- Config -----------------------------------------------------------------
// Every threshold is env-overridable so calibration never needs a code change.
function config() {
  return {
    // Arms real pauses. BOTH this and ACTUATOR_LIVE must be true before a single
    // ad is touched — two independent locks, because this writer runs unattended.
    live: process.env.PAUSER_LIVE === "true",

    // Evidence floor. A CTR comparison below this many impressions is measuring
    // noise, not the ad.
    minImpressions: num(process.env.PAUSER_MIN_IMPRESSIONS, 1000),

    // peer_ctr: pause under this fraction of the ad set's CTR (peers only).
    peerCtrRatio: num(process.env.PAUSER_PEER_CTR_RATIO, 0.5),
    // A peer benchmark needs real volume behind it or the ratio is meaningless.
    minPeerImpressions: num(process.env.PAUSER_MIN_PEER_IMPRESSIONS, 5000),
    minPeerAds: num(process.env.PAUSER_MIN_PEER_ADS, 2),

    // dead_clicks: spend accumulating at essentially zero CTR. Usually a no-op —
    // a safety net for a genuinely broken ad or destination.
    deadClickMax: num(process.env.PAUSER_DEAD_CLICK_MAX, 1),

    // concept_no_conversions: spend a concept may burn with zero conversions.
    // Default; tune per account (aim for 2-3x provenCac, see CALIBRATION above).
    conceptSpendLimit: num(process.env.PAUSER_CONCEPT_SPEND_LIMIT, 1000),
    provenCac: num(process.env.PAUSER_PROVEN_CAC, 500), // placeholder; tune per account

    // active_cap: max active ads per ad set (a soft 15-20 band works well).
    activeCap: num(process.env.PAUSER_ACTIVE_CAP, 18),

    // Blast radius. Overflow simply rolls into the next run, so a low number
    // costs time, never correctness. 25 in one morning is more account churn than
    // anyone can actually review, and while calibrating, slower is the point.
    maxPausesPerRun: num(process.env.PAUSER_MAX_PAUSES_PER_RUN, 10),

    // The active_cap rule gets its OWN, much smaller quota inside that budget.
    // The other rules take priority over the cap. The quality rules answer "is this ad bad?" from its own numbers; the cap
    // only answers "is this ad set crowded?", which is a weaker reason to retire
    // something — left unchecked it can take most of the slots and push
    // genuinely-failing ads into the next day's queue. It can only
    // ever spend what the quality rules leave behind, and never more than this.
    maxCapPausesPerRun: num(process.env.PAUSER_MAX_CAP_PAUSES_PER_RUN, 3),

    // New-ad grace window. The whole point of this engine is to make space for
    // NEW ads to get a fair test, so it must not retire them on arrival — and a
    // fresh ad is indistinguishable from a stale one on delivery metrics alone
    // (both look like "low impressions"). Exempts peer_ctr and active_cap only:
    // a broken ad is still broken on day one, and a concept's spend history is
    // independent of how new this particular instance is.
    newAdGraceDays: num(process.env.PAUSER_NEW_AD_GRACE_DAYS, 3),

    // active_cap only applies to ad sets that are actually delivering. Pausing
    // ads inside a switched-off ad set concentrates nothing — it just deletes
    // work you'd want back when the ad set is switched on again.
    minAdSetSpend14: num(process.env.PAUSER_MIN_ADSET_SPEND_14D, 50),
  };
}

// --- Data -------------------------------------------------------------------

// The active roster comes from ad_history, NOT from the insights tables: an ad
// that has never delivered has no basic_ad rows at all, and those never-delivered
// zombies are precisely what the active-ad cap needs to see.
async function fetchRoster() {
  const [ads, adsets] = await Promise.all([
    query(
      `SELECT toString(id)                             AS ad_id,
              argMax(name, updated_time)               AS ad_name,
              toString(argMax(ad_set_id, updated_time))AS adset_id,
              argMax(effective_status, updated_time)   AS effective_status,
              argMax(status, updated_time)             AS status,
              toString(min(created_time))              AS created_time
         FROM ${META}.ad_history
        GROUP BY id`
    ),
    query(
      `SELECT toString(id) AS adset_id, argMax(name, updated_time) AS adset_name
         FROM ${META}.ad_set_history GROUP BY id`
    ),
  ]);
  const names = new Map(adsets.results.map((r) => [r.adset_id, r.adset_name]));
  return ads.results.map((a) => ({
    adId: a.ad_id,
    adName: a.ad_name || null,
    adSetId: a.adset_id,
    adSetName: names.get(a.adset_id) || null,
    effectiveStatus: a.effective_status || null,
    status: a.status || null,
    createdTime: a.created_time || null,
  }));
}

// Per-ad delivery across all three windows in one pass, plus all-time conversions.
async function fetchPerformance() {
  const [perf, conv] = await Promise.all([
    query(
      `SELECT toString(ad_id) AS ad_id,
              sumIf(spend,              date >= today() - 7)  AS spend7,
              sumIf(impressions,        date >= today() - 7)  AS impr7,
              sumIf(inline_link_clicks, date >= today() - 7)  AS clicks7,
              sumIf(spend,              date >= today() - 14) AS spend14,
              sumIf(impressions,        date >= today() - 14) AS impr14,
              sumIf(inline_link_clicks, date >= today() - 14) AS clicks14,
              sum(spend)                                      AS spendAll,
              sum(impressions)                                AS imprAll,
              sum(inline_link_clicks)                         AS clicksAll
         FROM ${META}.basic_ad
        WHERE date >= %(since)s
        GROUP BY ad_id`,
      { since: LAUNCH_DATE }
    ),
    query(
      `SELECT toString(ad_id) AS ad_id, sum(value) AS conversions
         FROM ${META}.basic_ad_actions
        WHERE date >= %(since)s AND action_type IN (${THANKYOU_IN})
        GROUP BY ad_id`,
      { since: LAUNCH_DATE }
    ),
  ]);
  const byAd = new Map();
  for (const r of perf.results) {
    byAd.set(r.ad_id, {
      spend7: num(r.spend7, 0), impr7: num(r.impr7, 0), clicks7: num(r.clicks7, 0),
      spend14: num(r.spend14, 0), impr14: num(r.impr14, 0), clicks14: num(r.clicks14, 0),
      spendAll: num(r.spendAll, 0), imprAll: num(r.imprAll, 0), clicksAll: num(r.clicksAll, 0),
      conversions: 0,
    });
  }
  for (const r of conv.results) {
    const row = byAd.get(r.ad_id);
    if (row) row.conversions = num(r.conversions, 0);
    else byAd.set(r.ad_id, {
      spend7: 0, impr7: 0, clicks7: 0, spend14: 0, impr14: 0, clicks14: 0,
      spendAll: 0, imprAll: 0, clicksAll: 0, conversions: num(r.conversions, 0),
    });
  }
  return byAd;
}

const ZERO = {
  spend7: 0, impr7: 0, clicks7: 0, spend14: 0, impr14: 0, clicks14: 0,
  spendAll: 0, imprAll: 0, clicksAll: 0, conversions: 0,
};

function ctr(clicks, impressions) {
  return impressions > 0 ? clicks / impressions : 0;
}

// --- Rule evaluation --------------------------------------------------------

/**
 * Score the whole account and return the pause decisions, worst-first.
 *
 * Pure analysis — touches nothing. `preview()` and `run()` share it, so the
 * dry-run hit list is byte-for-byte the same reasoning the live sweep uses.
 *
 * @returns {Promise<{config, generatedAt, totals, decisions, spared, adSets}>}
 */
async function evaluate() {
  const cfg = config();
  const [roster, perfByAd, alreadyPaused] = await Promise.all([
    fetchRoster(),
    fetchPerformance(),
    // Best-effort: without a DB (local `graphed dev run`) we simply lose the
    // de-duplication, which degrades to the old behaviour rather than failing.
    db.enabled() ? db.pausedAdIds().catch(() => []) : Promise.resolve([]),
  ]);
  const alreadyPausedSet = new Set(alreadyPaused);

  const graceMs = cfg.newAdGraceDays * 86400 * 1000;
  const now = Date.now();
  const active = roster
    // `ad_history` lags Meta by days, so an ad this engine paused today still
    // reads ACTIVE here. Drop the ones we know we already retired.
    .filter((a) => a.effectiveStatus === "ACTIVE" && !alreadyPausedSet.has(a.adId))
    .map((a) => {
      const created = a.createdTime ? Date.parse(a.createdTime.replace(" ", "T") + "Z") : NaN;
      const ageDays = Number.isFinite(created) ? (now - created) / 86400000 : null;
      return {
        ...a,
        perf: perfByAd.get(a.adId) || ZERO,
        ageDays,
        // Unknown creation time is treated as OLD, not new: an ad we can't date
        // has almost certainly been around a while, and defaulting to "protected"
        // would quietly exempt the whole account from the two main rules.
        isNew: Number.isFinite(created) ? now - created < graceMs : false,
      };
    });

  // --- Ad-set aggregates (for peer CTR + the active cap) --------------------
  const adSets = new Map();
  for (const ad of active) {
    let s = adSets.get(ad.adSetId);
    if (!s) {
      s = {
        adSetId: ad.adSetId, adSetName: ad.adSetName, activeAds: 0,
        impr7: 0, clicks7: 0, impr14: 0, clicks14: 0, spend14: 0, delivering: 0,
      };
      adSets.set(ad.adSetId, s);
    }
    s.activeAds += 1;
    s.impr7 += ad.perf.impr7; s.clicks7 += ad.perf.clicks7;
    s.impr14 += ad.perf.impr14; s.clicks14 += ad.perf.clicks14;
    s.spend14 += ad.perf.spend14;
    if (ad.perf.impr14 > 0) s.delivering += 1;
  }

  // --- Concept rollup (medium-term rule) -----------------------------------
  // The same creative runs in up to 7 ad sets with wildly different CTR, but a
  // single instance accumulates spend far too slowly to ever judge on
  // conversions — a single ad rarely spends enough on its own.
  // Rolling up by ad_name is what makes the conversion test possible at all.
  // Rollup spans EVERY instance since launch (paused and archived included), so
  // a concept's full history counts against it, not just what's live today.
  const concepts = new Map();
  for (const ad of roster) {
    if (!ad.adName) continue;
    const p = perfByAd.get(ad.adId);
    if (!p) continue;
    let c = concepts.get(ad.adName);
    if (!c) {
      c = { concept: ad.adName, spendAll: 0, conversions: 0, imprAll: 0, clicksAll: 0, instances: 0 };
      concepts.set(ad.adName, c);
    }
    c.spendAll += p.spendAll;
    c.conversions += p.conversions;
    c.imprAll += p.imprAll;
    c.clicksAll += p.clicksAll;
    c.instances += 1;
  }

  const decisions = [];
  const spared = [];

  const push = (ad, rule, priority, reason, metrics) =>
    decisions.push({
      adId: ad.adId, adName: ad.adName, adSetId: ad.adSetId, adSetName: ad.adSetName,
      rule, priority, reason, metrics,
      spend14: Math.round(ad.perf.spend14 * 100) / 100,
      conversions: ad.perf.conversions,
    });

  for (const ad of active) {
    const p = ad.perf;

    // ---- GUARDRAIL 1 (absolute): any conversion makes an ad untouchable ----
    // This is the guardrail that stops the engine being actively harmful. Three
    // of the fifteen ads the peer-CTR rule flags today are converters, including
    // the single best one in the account.
    if (p.conversions > 0) {
      spared.push({
        adId: ad.adId, adName: ad.adName, adSetName: ad.adSetName,
        guardrail: "has_conversions", conversions: p.conversions,
        note: `${p.conversions} conversion(s) — never pause on delivery metrics`,
      });
      continue;
    }

    // ---- RULE 1: dead_clicks ----------------------------------------------
    if (p.impr14 >= cfg.minImpressions && p.clicks14 <= cfg.deadClickMax) {
      push(ad, "dead_clicks", 1,
        `${p.impr14.toLocaleString()} impressions in 14d for ${p.clicks14} click(s) — the ad or its destination is broken`,
        { impressions14: p.impr14, clicks14: p.clicks14, spend14: p.spend14 });
      continue;
    }

    // ---- RULE 2: peer_ctr (must fail BOTH windows) ------------------------
    // The candidate is excluded from its own benchmark — otherwise a dominant ad
    // is compared against itself and can never look bad.
    const s = adSets.get(ad.adSetId);
    const peer7 = { impr: s.impr7 - p.impr7, clicks: s.clicks7 - p.clicks7 };
    const peer14 = { impr: s.impr14 - p.impr14, clicks: s.clicks14 - p.clicks14 };
    const peerCtr7 = ctr(peer7.clicks, peer7.impr);
    const peerCtr14 = ctr(peer14.clicks, peer14.impr);
    const adCtr7 = ctr(p.clicks7, p.impr7);
    const adCtr14 = ctr(p.clicks14, p.impr14);

    const peerVolumeOk =
      peer14.impr >= cfg.minPeerImpressions && s.delivering - 1 >= cfg.minPeerAds;
    const fails7 =
      p.impr7 >= cfg.minImpressions && peerCtr7 > 0 && adCtr7 < cfg.peerCtrRatio * peerCtr7;
    const fails14 =
      p.impr14 >= cfg.minImpressions && peerCtr14 > 0 && adCtr14 < cfg.peerCtrRatio * peerCtr14;

    if (peerVolumeOk && fails7 && fails14 && ad.isNew) {
      spared.push({
        adId: ad.adId, adName: ad.adName, adSetName: ad.adSetName,
        guardrail: "new_ad_grace",
        note: `${ad.ageDays.toFixed(1)}d old — inside the ${cfg.newAdGraceDays}-day grace window, ` +
          `weak CTR so far but not yet a fair test`,
      });
      continue;
    }
    if (peerVolumeOk && fails7 && fails14) {
      push(ad, "peer_ctr", 2,
        `CTR ${(adCtr14 * 100).toFixed(2)}% vs ad-set peers ${(peerCtr14 * 100).toFixed(2)}% ` +
        `(${Math.round((adCtr14 / peerCtr14) * 100)}% of peer) — confirmed on both 7d and 14d, no conversions`,
        {
          ctr7: adCtr7, peerCtr7, ctr14: adCtr14, peerCtr14,
          pctOfPeer14: Math.round((adCtr14 / peerCtr14) * 100),
          impressions7: p.impr7, impressions14: p.impr14, spend14: p.spend14,
        });
      continue;
    }

    // ---- RULE 3: concept_no_conversions -----------------------------------
    const c = ad.adName ? concepts.get(ad.adName) : null;
    if (c && c.spendAll >= cfg.conceptSpendLimit && c.conversions === 0) {
      push(ad, "concept_no_conversions", 3,
        `concept "${c.concept}" has spent $${Math.round(c.spendAll).toLocaleString()} across ` +
        `${c.instances} ad set instance(s) since launch with zero conversions — ` +
        `past the $${cfg.conceptSpendLimit.toLocaleString()} limit, against the ` +
        `$${cfg.provenCac.toLocaleString()} a proven concept needs per conversion`,
        {
          concept: c.concept, conceptSpend: Math.round(c.spendAll),
          conceptConversions: 0, conceptInstances: c.instances,
          conceptCtr: ctr(c.clicksAll, c.imprAll),
        });
      continue;
    }
  }

  // ---- RULE 4: active_cap ------------------------------------------------
  // The mechanism that actually makes space. Ranked LEAST-HARM FIRST: ads that
  // never got delivery are pure clutter (no evidence to lose by retiring them),
  // then the weakest evidence-bearing ads by peer-relative CTR.
  const alreadyPausing = new Set(decisions.map((d) => d.adId));
  for (const s of adSets.values()) {
    const overflow = s.activeAds - cfg.activeCap;
    if (overflow <= 0) continue;

    // Only concentrate delivery where there IS delivery. A switched-off ad set
    // can hold 21 active ads and spend $0 — thinning it changes nothing today and
    // costs work the day it gets switched back on.
    if (s.spend14 < cfg.minAdSetSpend14) {
      spared.push({
        adSetId: s.adSetId, adSetName: s.adSetName, guardrail: "ad_set_not_delivering",
        note: `${s.activeAds} active ads but only $${Math.round(s.spend14)} spent in 14d — ` +
          `ad set isn't delivering, so the cap has nothing to concentrate`,
      });
      continue;
    }

    const peerCtr14 = ctr(s.clicks14, s.impr14);
    const eligible = active
      .filter((a) =>
        a.adSetId === s.adSetId &&
        a.perf.conversions === 0 &&
        !alreadyPausing.has(a.adId) &&
        !a.isNew) // new ads are what the cap is making space FOR
      .map((a) => ({
        ad: a,
        // Below the evidence floor after the grace window means Meta has had the
        // ad for days and still won't spend on it. That IS a signal — the auction
        // has judged it — and it's the cheapest thing to retire, because there is
        // no measurable result to throw away.
        starved: a.perf.impr14 < cfg.minImpressions,
        ratio: peerCtr14 > 0 ? ctr(a.perf.clicks14, a.perf.impr14) / peerCtr14 : 0,
      }))
      .sort((x, y) => {
        if (x.starved !== y.starved) return x.starved ? -1 : 1;
        if (x.starved) return x.ad.perf.impr14 - y.ad.perf.impr14;
        return x.ratio - y.ratio;
      });

    // Rules 1-3 may already be retiring some of this ad set's ads, so only ask
    // the cap for the shortfall that remains.
    const alreadyHere = decisions.filter((d) => d.adSetId === s.adSetId).length;
    const need = overflow - alreadyHere;
    for (const e of eligible.slice(0, Math.max(0, need))) {
      push(e.ad, "active_cap", 4,
        `ad set has ${s.activeAds} active ads (cap ${cfg.activeCap}) — ` +
        (e.starved
          ? `starved at ${e.ad.perf.impr14.toLocaleString()} impressions in 14d ` +
            `(under the ${cfg.minImpressions.toLocaleString()} needed to judge it) ` +
            `after ${e.ad.ageDays === null ? "?" : Math.round(e.ad.ageDays)}d live`
          : `weakest of the set at ${Math.round(e.ratio * 100)}% of peer CTR`),
        {
          adSetActiveAds: s.activeAds, cap: cfg.activeCap,
          starved: e.starved, ageDays: e.ad.ageDays,
          impressions14: e.ad.perf.impr14, pctOfPeer14: Math.round(e.ratio * 100),
          spend14: e.ad.perf.spend14,
        });
      alreadyPausing.add(e.ad.adId);
    }
  }

  // ---- GUARDRAIL 2 (absolute): never take an ad set to zero active ads ----
  // Applied last, after every rule has had its say, so it can see the full
  // proposed damage per ad set rather than one decision at a time.
  const perfOf = new Map(active.map((a) => [a.adId, a.perf]));
  const reprieved = new Set();
  for (const s of adSets.values()) {
    const forSet = decisions.filter((d) => d.adSetId === s.adSetId);
    if (forSet.length < s.activeAds) continue; // ad set keeps at least one ad

    // Every ad in the set is slated for pausing, which would take it to zero
    // delivery. Keep the best of a bad bunch, chosen explicitly: highest 14d CTR,
    // then most impressions. Never leave the choice to array order.
    const keep = forSet
      .map((d) => ({ d, p: perfOf.get(d.adId) || ZERO }))
      .sort((x, y) => ctr(y.p.clicks14, y.p.impr14) - ctr(x.p.clicks14, x.p.impr14) || y.p.impr14 - x.p.impr14)[0];
    reprieved.add(keep.d.adId);
    spared.push({
      adId: keep.d.adId, adName: keep.d.adName, adSetName: keep.d.adSetName,
      guardrail: "last_active_in_ad_set",
      note: `pausing all ${s.activeAds} ads would take "${keep.d.adSetName}" to zero delivery — ` +
        `kept as its strongest remaining ad (CTR ${(ctr(keep.p.clicks14, keep.p.impr14) * 100).toFixed(2)}%)`,
    });
  }
  const kept = decisions.filter((d) => !reprieved.has(d.adId));

  // Worst-first ordering: rule precedence, then biggest recent waste.
  kept.sort((a, b) => a.priority - b.priority || b.spend14 - a.spend14);

  // --- Budget allocation: QUALITY RULES FIRST, cap takes the remainder -------
  // The quality rules (dead_clicks, peer_ctr, concept_no_conversions) judge an ad
  // on its own performance. active_cap judges only its neighbours' crowding — a
  // weaker reason to retire something, and one that regenerates every day as long
  // as an ad set is over the cap. Letting the two compete for one budget meant
  // crowding evicted genuine failures from the run. So they no longer compete:
  // quality rules draw from the full budget, and the cap spends only what's left,
  // bounded by its own quota. Anything unfunded rolls to the next run.
  const quality = kept.filter((d) => d.rule !== "active_cap");
  const capRule = kept.filter((d) => d.rule === "active_cap");

  const qualityFunded = quality.slice(0, cfg.maxPausesPerRun);
  const capBudget = Math.max(
    0,
    Math.min(cfg.maxCapPausesPerRun, cfg.maxPausesPerRun - qualityFunded.length)
  );
  const capFunded = capRule.slice(0, capBudget);

  const capped = [...qualityFunded, ...capFunded];
  const deferred = [...quality.slice(qualityFunded.length), ...capRule.slice(capFunded.length)];

  return {
    generatedAt: new Date().toISOString(),
    config: cfg,
    totals: {
      activeAds: active.length,
      excludedAlreadyPaused: roster.filter(
        (a) => a.effectiveStatus === "ACTIVE" && alreadyPausedSet.has(a.adId)
      ).length,
      adSets: adSets.size,
      spend14: Math.round([...adSets.values()].reduce((t, s) => t + s.spend14, 0)),
      proposed: capped.length,
      byQualityRules: qualityFunded.length,
      byActiveCap: capFunded.length,
      capQuota: cfg.maxCapPausesPerRun,
      deferredByCap: capRule.length - capFunded.length,
      deferred: deferred.length,
      sparedByGuardrail: spared.length,
      spendFreed14: Math.round(capped.reduce((t, d) => t + d.spend14, 0)),
    },
    decisions: capped,
    deferred,
    spared,
    adSets: [...adSets.values()]
      .map((s) => ({
        adSetId: s.adSetId, adSetName: s.adSetName, activeAds: s.activeAds,
        overCap: Math.max(0, s.activeAds - cfg.activeCap),
        spend14: Math.round(s.spend14),
        ctr14: ctr(s.clicks14, s.impr14),
        pausing: capped.filter((d) => d.adSetId === s.adSetId).length,
      }))
      .sort((a, b) => b.activeAds - a.activeAds),
  };
}

/** Dry run: the full hit list with reasons, guaranteed to touch nothing. */
async function preview() {
  const result = await evaluate();
  return { ...result, mode: "preview", wouldPause: result.decisions.length };
}

/**
 * Execute the sweep.
 *
 * Re-reads each candidate's live status from the Graph API before pausing it.
 * The warehouse is a snapshot and ad_history can lag; without this check the
 * engine can act on an ad someone already paused by hand. Bounded at
 * maxPausesPerRun calls, well inside the account's request budget (Meta code 17
 * "too many API calls" has bitten this project before — see README).
 */
// The Graphed Meta source can stop syncing while still reporting "ready". Stale
// insights understate every 7d/14d window and hide ads created since the last sync,
// so pausing on them judges ads on missing days. A healthy daily sync is ~19h old
// at the 13:00 UTC sweep.
const MAX_DATA_AGE_HOURS = num(process.env.PAUSER_MAX_DATA_AGE_HOURS, 36);

async function dataStaleness() {
  const r = await query(
    `SELECT dateDiff('hour', least(
              (SELECT max(_fivetran_synced) FROM ${META}.basic_ad),
              (SELECT max(_fivetran_synced) FROM ${META}.ad_history)), now()) AS age_h,
            (SELECT toString(max(date)) FROM ${META}.basic_ad) AS last_day`
  );
  const { age_h, last_day } = r.results[0] || {};
  const age = Number(age_h);
  if (Number.isFinite(age) && age <= MAX_DATA_AGE_HOURS) return null;
  return `Meta warehouse data is stale (last synced ${Number.isFinite(age) ? age + "h" : "?"} ago, ` +
    `last day ${last_day || "none"}) — not pausing on it`;
}

async function run({ actor = "pauser" } = {}) {
  const cfg = config();
  const result = await evaluate();
  const stale = await dataStaleness();
  if (stale) result.totals = { ...result.totals, dataStale: stale };
  const armed = cfg.live && meta.live() && !stale;
  const results = [];

  for (const d of result.decisions) {
    const outcome = { ...d, executed: false, dryRun: !armed, error: null };

    // Not armed: record the decision and make NO Graph calls at all. The
    // pre-flight status check below exists only to protect a real write, and a
    // dry run that burns 25 requests a night for nothing is exactly how this
    // account hits Meta error code 17 (see README).
    if (!armed) {
      outcome.skipped = stale || (cfg.live ? "ACTUATOR_LIVE is not true" : "PAUSER_LIVE is not true");
      results.push(outcome);
      continue;
    }

    try {
      const liveNow = await meta.adStatus(d.adId);
      if (liveNow.error) throw new Error(liveNow.error);
      if ((liveNow.status || "").toUpperCase() !== "ACTIVE") {
        outcome.skipped = `already ${liveNow.status || "unknown"} on Meta`;
        results.push(outcome);
        continue;
      }
      const r = await meta.setAdStatus(d.adId, "PAUSED");
      outcome.executed = !r.dryRun;
      outcome.dryRun = Boolean(r.dryRun);
      results.push(outcome);
    } catch (e) {
      outcome.error = e.message;
      results.push(outcome);
    }
  }

  return {
    ...result,
    mode: armed ? "live" : "dry-run",
    armed,
    decisions: results,
    executed: results.filter((r) => r.executed).length,
    failed: results.filter((r) => r.error).length,
    skipped: results.filter((r) => r.skipped).length,
  };
}

module.exports = { evaluate, preview, run, config, LAUNCH_DATE };
