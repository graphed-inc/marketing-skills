"use strict";

const path = require("path");
const express = require("express");
const { CHANNELS, RANGES } = require("./channels");
const meta = require("./meta");
const google = require("./google");
const db = require("./db");
const hubspot = require("./hubspot");
const storage = require("./storage");
const pauser = require("./pauser");
const reddit = require("./reddit");
const editor = require("./editor");
const { isMetaId, badStorageKey, isMediaContentType, csrfProblem } = require("./guards");
const { safeFetchImage } = require("./safe_fetch");
const gadsLocks = require("./gads_locks");
const conns = require("./graphed_conn");

const app = express();
const PORT = process.env.PORT || 3000;

// Default Meta ad set for launches that name none (clients/sources.json
// meta.default_ad_set, or META_DEFAULT_AD_SET_ID). A launch may override adSetId.
// Null = every launch must pick an ad set.
const _defaultAdSet = (require("./sources").raw.meta || {}).default_ad_set || {};
const DEFAULT_AD_SET = {
  id: process.env.META_DEFAULT_AD_SET_ID || _defaultAdSet.id || null,
  name: process.env.META_DEFAULT_AD_SET_NAME || _defaultAdSet.name || null,
};
const NO_AD_SET = "pick an ad set (or set meta.default_ad_set in clients/sources.json)";

// Google's default target ad group is not hard-coded — RSAs must land in an
// existing SEARCH ad group, and the id is account-specific. Set
// GOOGLE_DEFAULT_AD_GROUP_ID once /api/google/adgroups lists the options
// (pick one in a non-brand Search campaign); until then a Google
// launch must supply adGroupId explicitly.
const DEFAULT_AD_GROUP = {
  id: process.env.GOOGLE_DEFAULT_AD_GROUP_ID || null,
  name: process.env.GOOGLE_DEFAULT_AD_GROUP_NAME || "(set GOOGLE_DEFAULT_AD_GROUP_ID)",
};

// Per-channel write actuator. Both modules expose the same contract:
// createPausedAd(pkg) -> { dryRun, adId, payloads, appliedRules, intent? }, plus
// live() and a verify(). server.js stays channel-agnostic on the approve path.
const ACTUATORS = { meta, google };
function actuatorFor(channel) {
  return ACTUATORS[channel] || meta;
}
// Channel-appropriate target context for the approvals view.
function targetContext(channel, targetId) {
  return channel === "google" ? google.adGroupContext(targetId) : meta.adSetContext(targetId);
}

// Ruleset naming: ad names are lowercase, dashes for spaces, short.
function slugName(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

// --- Ad copy destination URL ------------------------------------------------
// A destination is a DECISION, not something this app should invent. Choosing it
// belongs to whatever produces the creative (a person or a creative agent), which
// should pick the landing page on traffic + qualified pipeline + closed-won and
// match the page's argument to the ad's.
//
// What lives here is only a last-resort backstop so a copy package that arrived
// without a `link` can still be pushed rather than dying at the approve gate. It
// deliberately picks the most NEUTRAL destination, never a clever one, and marks
// the creative so the miss is visible instead of looking like a choice.
//
// BANNED as ad destinations: clients/sources.json brand.banned_paths. Typical
// entries: a sales booking page (a utility, not an argument — cold ad traffic
// lands on a form with no proof; its flattering first-touch numbers are people
// SENT there by sales who had already decided) and any page that draws volume
// but no qualified pipeline.
const BRAND = require("./sources").brand; // clients/sources.json
const LINK_SIGNUP = BRAND.signup_url || BRAND.site;
const LINK_FALLBACK = BRAND.site;
const BANNED_DESTINATIONS = BRAND.banned_paths || ["/thankyou", "/404"];

// True when a URL is a page ads must never point at. Signup is the one product-app
// destination that IS allowed (an explicit self-serve CTA).
function isBannedDestination(url) {
  const u = String(url || "").toLowerCase();
  if (!u) return false;
  if (u.startsWith(LINK_SIGNUP.toLowerCase())) return false;
  if (/meetings\.hubspot\.com/.test(u)) return true;
  const path = u.replace(/^https?:\/\/[^/]+/, "").split("?")[0].replace(/\/$/, "");
  return BANNED_DESTINATIONS.includes(path);
}

function linkForCta(cta) {
  const type = meta.resolveCta(cta);
  return type === "SIGN_UP" ? LINK_SIGNUP : LINK_FALLBACK;
}

// Fill in a copy package's `link` when the producer left it out, and refuse to keep
// a banned one. Returns { copy, autofilled, replaced } so callers can flag it.
function withResolvedLink(copy) {
  if (!copy || typeof copy !== "object") return { copy, autofilled: false, replaced: false };
  if (copy.link && !isBannedDestination(copy.link)) {
    return { copy, autofilled: false, replaced: false };
  }
  const replaced = Boolean(copy.link);
  return {
    copy: { ...copy, link: linkForCta(copy.cta) },
    autofilled: !replaced,
    replaced,
  };
}

// --- Core approve path: create the PAUSED ad (or dry-run) + audit ---
async function approveLaunch(id, actor) {
  const launch = await db.getLaunch(id);
  if (!launch) return { code: 404, error: "launch not found" };
  if (launch.status !== "pending_approval") {
    return { code: 409, error: `launch is '${launch.status}', not pending_approval` };
  }
  // Claim the launch BEFORE any platform call, atomically: the UPDATE only
  // matches while the launch is still pending_approval, so when two people
  // approve at once exactly one request gets the row and the other gets 409
  // instead of creating the ads twice. A clone can take a minute (one Graph
  // round-trip per ad); 'pushing' also shows that in the UI.
  const claimed = await db.claimLaunch(id, "pending_approval", "pushing");
  if (!claimed) {
    const now = await db.getLaunch(id);
    return { code: 409, error: `launch is '${now ? now.status : "gone"}', not pending_approval` };
  }
  await db.addEvent(id, { actor, action: "approved" });
  await db.addEvent(id, { actor, action: "push_started" });
  try {
    // The launch's target container lives in the generic ad_set_id column — an
    // ad set for Meta, an ad group for Google. Expose it under both names so each
    // actuator finds the field it reads.
    const pkg = { ...launch.package, adSetId: launch.ad_set_id, adGroupId: launch.ad_set_id };

    // Clone launches duplicate a whole ad set (not a single creative) → single op.
    if (launch.channel === "meta" && pkg.type === "clone_adset") {
      const result = await meta.duplicateAdSet(pkg);
      const status = result.dryRun ? "approved" : "pushed";
      // A clone can half-succeed: the ad set lands but some ads refuse to copy.
      // Persist that — per-ad outcomes used to exist only in the HTTP response.
      const failed = result.adErrors || [];
      const error = failed.length
        ? `partial: ${failed.length} of ${(pkg.adIds || []).length} ads failed to copy — ${failed.map((f) => `${f.sourceAdId}: ${f.userTitle || f.error}`).join(" | ")}`
        : null;
      const updated = await db.updateLaunch(id, { status, externalId: result.adId, error });
      if (!result.dryRun) {
        await db.setResults(id, [
          ...(result.createdAdIds || []).map((adId) => ({ adSetId: result.adSetId, adId, ok: true, dryRun: false })),
          ...failed.map((f) => ({ adSetId: result.adSetId, sourceAdId: f.sourceAdId, ok: false, error: f.error, apiError: f })),
        ]);
      }
      await db.addEvent(id, {
        actor,
        action: result.dryRun ? "dry_run" : "pushed",
        detail: { payloads: result.payloads, createdAdIds: result.createdAdIds, adErrors: result.adErrors },
      });
      return { launch: updated, result };
    }

    // Google clone — re-create an ad / ad group (Google has no copy API). Single op.
    if (launch.channel === "google" && (pkg.type === "clone_ad" || pkg.type === "clone_adgroup")) {
      const result = pkg.type === "clone_ad" ? await google.duplicateAd(pkg) : await google.duplicateAdGroup(pkg);
      const status = result.dryRun ? "approved" : "pushed";
      const updated = await db.updateLaunch(id, { status, externalId: result.adId });
      await db.addEvent(id, { actor, action: result.dryRun ? "dry_run" : "pushed", detail: { payloads: result.payloads } });
      return { launch: updated, result };
    }

    // Creative launch — fan out over 1..N target ad sets in this ONE approval.
    const targets = Array.isArray(pkg.targets) && pkg.targets.length
      ? pkg.targets
      : [{ adSetId: launch.ad_set_id, adSetName: pkg.adSetName }];
    const actuator = actuatorFor(launch.channel);
    const results = [];
    for (const t of targets) {
      try {
        const r = await actuator.createAd({ ...pkg, adSetId: t.adSetId, adGroupId: t.adSetId, adSetName: t.adSetName });
        results.push({ adSetId: t.adSetId, adSetName: t.adSetName, adId: r.adId || null, dryRun: !!r.dryRun, ok: true });
      } catch (e) {
        results.push({ adSetId: t.adSetId, adSetName: t.adSetName, ok: false, error: e.message, apiError: e.meta || e.google || null });
      }
    }
    const ok = results.filter(r => r.ok);
    const anyLive = ok.some(r => !r.dryRun);
    const allFailed = ok.length === 0;
    const status = allFailed ? "failed" : (anyLive ? "pushed" : "approved");
    const externalId = ok.filter(r => r.adId).map(r => r.adId).join(",") || null;
    const error = allFailed ? results.map(r => `${r.adSetName}: ${r.error}`).join(" | ")
      : (ok.length < results.length ? `partial: ${results.filter(r=>!r.ok).map(r=>r.adSetName).join(", ")} failed` : null);
    const updated = await db.updateLaunch(id, { status, externalId, error });
    await db.setResults(id, results); // per-target outcomes for the launched view
    await db.addEvent(id, {
      actor,
      action: allFailed ? "failed" : (anyLive ? "pushed" : "dry_run"),
      detail: { targets: targets.length, results },
    });

    // Versioned replace (revision) — only meaningful for a single-target launch.
    if (anyLive && launch.parent_id && targets.length === 1) {
      try {
        const parent = await db.getLaunch(launch.parent_id);
        if (parent && parent.external_id) {
          if (parent.channel === "google") await google.setAdStatus(parent.ad_set_id, parent.external_id, "PAUSED");
          else await meta.setAdStatus(parent.external_id, "PAUSED");
        }
        await db.markSuperseded(launch.parent_id, launch.id);
        await db.addEvent(id, { actor, action: "superseded_parent", detail: { parentId: launch.parent_id } });
      } catch (e) {
        await db.addEvent(id, { actor, action: "supersede_failed", detail: { parentId: launch.parent_id, error: e.message } });
      }
    }
    if (allFailed) return { code: 502, error, detail: results.map(r => r.apiError).filter(Boolean)[0] || null, results };
    return { launch: updated, results };
  } catch (err) {
    // A clone that died mid-tree still created the ad set on Meta — store that id
    // as the external_id so the failed launch points at the object to clean up.
    await db.updateLaunch(id, { status: "failed", error: err.message, externalId: err.newAdSetId || null });
    const detail = err.meta || err.google || null;
    await db.addEvent(id, { actor, action: "failed", detail: { error: err.message, apiError: detail, orphanAdSetId: err.newAdSetId || null } });
    return { code: 502, error: err.message, detail };
  }
}

app.use(express.static(path.join(__dirname, "..", "public")));

// CSRF: refuse a state-changing /api call made by a page on another site (the
// Graphed login cookie would ride along). Same-origin pages and server-to-server
// callers (bin/ tools, curl, cron) pass. GET/HEAD are never state-changing here,
// so the public GET /api/reddit/callback is unaffected. See guards.csrfProblem.
app.use((req, res, next) => {
  const problem = csrfProblem({ method: req.method, path: req.path, headers: req.headers });
  if (problem) return res.status(403).json({ error: `forbidden: ${problem}` });
  next();
});

// Meta object ids go into Graph API paths: digits only, or 400.
function badMetaIds(res, fields) {
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === "") continue;
    const list = Array.isArray(value) ? value : [value];
    for (const v of list) {
      if (!isMetaId(v)) {
        res.status(400).json({ error: `${name} must be a numeric Meta id` });
        return true;
      }
    }
  }
  return false;
}
// Storage keys must point at this app's own creatives/ or references/ objects.
function badKeys(res, fields) {
  for (const [name, value] of Object.entries(fields)) {
    const bad = badStorageKey(value);
    if (bad !== null) {
      res.status(400).json({ error: `${name} has a storage key outside creatives/ or references/: ${String(bad).slice(0, 80)}` });
      return true;
    }
  }
  return false;
}

// 6mb: creative source HTML (with inlined logo/art) rides in edit requests.
app.use(express.json({ limit: "6mb" }));

// --- Health check ---
// Health + arming state. `armed` is here for one specific reason: a secret
// change alone does NOT restart the container, and `graphed deploy` only rolls
// out when the IMAGE changes — so setting PAUSER_LIVE=true and redeploying an
// unchanged tree leaves the old value live with no visible sign. Hit this after
// any secret change to see what the RUNNING process actually has.
app.get("/health", (_req, res) =>
  res.json({
    ok: true,
    pauser: {
      pauserLive: process.env.PAUSER_LIVE === "true",
      pauserLiveRaw: process.env.PAUSER_LIVE ?? null,
      actuatorLive: meta.live(),
      armed: process.env.PAUSER_LIVE === "true" && meta.live(),
    },
  })
);

// --- Object storage self-test: put → get → delete a tiny probe object ---
app.get("/api/storage/verify", async (_req, res) => {
  if (!storage.configured()) {
    return res.status(503).json({ ok: false, error: "GRAPHED_STORAGE_* not injected in this runtime" });
  }
  try {
    const key = storage.keyFor({ prefix: "_healthcheck", name: "probe", ext: "txt" });
    const body = `ok ${new Date().toISOString()}`;
    await storage.putObject(key, body, "text/plain");
    const roundTrip = (await storage.getObjectBuffer(key)).toString("utf8");
    await storage.deleteObject(key);
    res.json({ ok: roundTrip === body, bucket: process.env.GRAPHED_STORAGE_BUCKET, key });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

// --- Reddit Ads OAuth (src/reddit.js) ---
// /connect is private (Graphed session required); /callback is the one public
// route on the service and is useless without a state minted by /connect.
app.get("/api/reddit/connect", async (_req, res) => {
  if (!reddit.configured()) return res.status(503).send("REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET / REDDIT_REDIRECT_URI not set yet.");
  try {
    res.redirect(await reddit.startAuthorization());
  } catch (err) {
    res.status(500).send(`Could not start Reddit authorization: ${err.message}`);
  }
});

app.get("/api/reddit/callback", async (req, res) => {
  const page = (title, msg) =>
    `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
    `<body style="font:16px system-ui;max-width:560px;margin:15vh auto;padding:0 16px">` +
    `<h2>${title}</h2><p>${msg}</p></body>`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  if (!reddit.configured()) return res.status(503).send(page("Reddit not configured", "App credentials are not set."));
  try {
    const { scope } = await reddit.handleCallback({
      code: req.query.code,
      state: req.query.state,
      error: req.query.error,
    });
    console.log(`[reddit] connected via OAuth (scope=${scope})`);
    res.send(page("Reddit Ads connected ✅", `Scopes: ${esc(scope || "n/a")}. You can close this tab.`));
  } catch (err) {
    console.warn(`[reddit] callback failed: ${err.message}`);
    res.status(400).send(page("Reddit connection failed", esc(err.message)));
  }
});

app.get("/api/reddit/verify", async (_req, res) => {
  const result = await reddit.verify();
  res.status(result.ok ? 200 : 502).json(result);
});

// Thin pass-through to the Reddit Ads API v3 for scripted builds/management
// (bin/ scripts drive it with the Graphed session cookie). Private like every
// other /api route; writes are gated on ACTUATOR_LIVE, same lock as Meta.
// Body: { method: "GET"|"POST"|"PATCH"|"DELETE", path: "/ad_groups/123", body? }
app.post("/api/reddit/call", async (req, res) => {
  const { method = "GET", path: p, body } = req.body || {};
  const m = String(method).toUpperCase();
  if (!["GET", "POST", "PATCH", "DELETE"].includes(m) || typeof p !== "string" || !p.startsWith("/")) {
    return res.status(400).json({ error: "need { method, path: '/…', body? }" });
  }
  if (m !== "GET" && !meta.live()) return res.status(403).json({ error: "ACTUATOR_LIVE is off — Reddit writes disarmed" });
  try {
    res.json(await reddit.api(m, p, body));
  } catch (err) {
    res.status(502).json({ error: err.message, reddit: err.reddit || null });
  }
});

// Reddit ingests creative media by URL. This hands out a time-limited signed
// GET (1h — the gateway rejects longer) for an object uploaded via
// /api/creative/upload-url.
app.get("/api/reddit/media-url", async (req, res) => {
  if (!storage.configured()) return res.status(503).json({ error: "object storage not configured" });
  if (!req.query.key) return res.status(400).json({ error: "key required" });
  if (badKeys(res, { key: String(req.query.key) })) return;
  try {
    res.json({ url: await storage.presignGet(String(req.query.key), 3600) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Graphed connections (Settings → Connections) ---
// The user signs in to Meta Ads / Google Ads on graphed.com; the app keeps the connection id and which ad
// account / customer to act on. Live calls (pause, clone, launch, Google Ads mutations) then run through it.
const whoIs = (req) => String(req.headers["x-graphed-user-email"] || req.headers["x-auth-request-email"] || req.headers["x-forwarded-email"] || "").toLowerCase();
const connErr = (res, err) => res.status(err.status || 502).json({ error: err.message });
app.get("/api/connections", async (_req, res) => {
  try { res.json({ providers: await conns.refresh() }); } catch (err) { connErr(res, err); }
});
app.get("/api/connections/available", async (_req, res) => {
  try { res.json(await conns.available()); } catch (err) { connErr(res, err); }
});
app.post("/api/connections/:provider/start", async (req, res) => {
  try { res.json(await conns.start(req.params.provider, { by: whoIs(req) })); } catch (err) { connErr(res, err); }
});
app.post("/api/connections/:provider/use", async (req, res) => {
  try { res.json(await conns.use(req.params.provider, (req.body || {}).connectionId)); } catch (err) { connErr(res, err); }
});
app.get("/api/connections/:provider/accounts", async (req, res) => {
  try { res.json({ accounts: await conns.accounts(req.params.provider) }); } catch (err) { connErr(res, err); }
});
app.post("/api/connections/:provider/account", async (req, res) => {
  try { res.json(await conns.setAccount(req.params.provider, (req.body || {}).account, (req.body || {}).name)); } catch (err) { connErr(res, err); }
});
app.post("/api/connections/:provider/remove", async (req, res) => {
  try { res.json(await conns.remove(req.params.provider)); } catch (err) { connErr(res, err); }
});

// --- Meta connection check (READ-ONLY) ---
app.get("/api/meta/verify", async (_req, res) => {
  const result = await meta.verify();
  res.status(result.ok ? 200 : 502).json(result);
});

// --- Ad sets (READ-ONLY) ---
// Ad-set list backs the push picker. Meta's Graph API flaps intermittently, so
// keep the last successful result and serve it if a live fetch fails/empties —
// the picker must never silently collapse to a single option.
let _adsetCache = { adsets: null, ts: 0 };
app.get("/api/meta/adsets", async (_req, res) => {
  try {
    const adsets = await meta.listAdSets();
    if (Array.isArray(adsets) && adsets.length) {
      _adsetCache = { adsets, ts: Date.now() };
      return res.json({ adsets, cached: false });
    }
    // Empty (rare) — fall back to last-good if we have it.
    if (_adsetCache.adsets) return res.json({ adsets: _adsetCache.adsets, cached: true, stale: true });
    return res.json({ adsets: [] });
  } catch (err) {
    console.error("/api/meta/adsets failed:", err.message);
    // Meta flapped — serve the last-good list rather than a 502 that empties the picker.
    if (_adsetCache.adsets) return res.json({ adsets: _adsetCache.adsets, cached: true, stale: true, error: err.message });
    res.status(502).json({ error: err.message });
  }
});

// --- Clone read layer (READ-ONLY): pickers for the duplicate-a-winner flow ---
// Source campaigns to duplicate.
app.get("/api/meta/campaigns", async (_req, res) => {
  try {
    res.json({ campaigns: await meta.listCampaigns() });
  } catch (err) {
    console.error("/api/meta/campaigns failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// A campaign's ad sets + ads — the source structure + the "which ads to bring"
// checkbox list. ?campaignId=<id> (required).
app.get("/api/meta/campaign", async (req, res) => {
  const id = req.query.campaignId;
  if (!id) return res.status(400).json({ error: "campaignId is required" });
  if (badMetaIds(res, { campaignId: id })) return;
  try {
    const [adsets, ads] = await Promise.all([
      meta.listAdSetsInCampaign(id),
      meta.listAdsInCampaign(id),
    ]);
    res.json({ campaignId: id, adsets, ads });
  } catch (err) {
    console.error("/api/meta/campaign failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// Ads inside a source ad set — the "which ads to bring along" checkboxes for a
// clone. ?adSetId=<id> (required).
app.get("/api/meta/adset/ads", async (req, res) => {
  const id = req.query.adSetId;
  if (!id) return res.status(400).json({ error: "adSetId is required" });
  if (badMetaIds(res, { adSetId: id })) return;
  try {
    res.json({ adSetId: id, ads: await meta.listAdsInAdSet(id) });
  } catch (err) {
    console.error("/api/meta/adset/ads failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// Why did a clone copy some ads and not others? Read-only: for each ad id, the
// creative's placement-customization shape vs. the destination ad set's
// placements. ?adIds=<csv>&destAdSetId=<id>
app.get("/api/meta/ad-copy-diag", async (req, res) => {
  const adIds = String(req.query.adIds || "").split(",").map((s) => s.trim()).filter(Boolean);
  const dest = req.query.destAdSetId;
  if (!adIds.length || !dest) return res.status(400).json({ error: "adIds (csv) and destAdSetId are required" });
  if (badMetaIds(res, { adIds, destAdSetId: dest })) return;
  try {
    const out = [];
    for (const id of adIds) {
      try {
        out.push(await meta.diagnoseAdCopy(id, dest));
      } catch (e) {
        out.push({ adId: id, error: e.message, detail: e.meta || null });
      }
    }
    res.json({ destAdSetId: dest, ads: out });
  } catch (err) {
    console.error("/api/meta/ad-copy-diag failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// Raw creative JSON for one ad — read-only, for working out what a legacy
// creative carries that a copy can't re-create. ?adId=<id>
app.get("/api/meta/ad-creative-raw", async (req, res) => {
  if (!req.query.adId) return res.status(400).json({ error: "adId is required" });
  if (badMetaIds(res, { adId: req.query.adId })) return;
  try {
    res.json(await meta.adCreativeRaw(req.query.adId));
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// Compare two sets of video assets by duration — for checking a rebuilt creative
// whose video ids Meta re-minted. ?source=<csv>&clone=<csv>
app.get("/api/meta/videos-match", async (req, res) => {
  const split = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (badMetaIds(res, { source: split(req.query.source), clone: split(req.query.clone) })) return;
  try {
    res.json(await meta.videosMatch(split(req.query.source), split(req.query.clone)));
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// Account audiences for the include/exclude pickers. Custom = union-combinable
// by id; saved = targeting specs (merged in). Returns both, matched by name so
// the UI can flag whether the audiences a creative recommends exist.
app.get("/api/meta/audiences", async (_req, res) => {
  try {
    const [custom, saved] = await Promise.all([
      meta.listCustomAudiences(),
      meta.listSavedAudiences(),
    ]);
    // defaultExclude: audience names pre-checked as exclusions in the clone
    // builder (clients/sources.json meta.default_exclude_audiences).
    const defaultExclude = (require("./sources").raw.meta || {}).default_exclude_audiences || [];
    res.json({ custom, saved, defaultExclude });
  } catch (err) {
    console.error("/api/meta/audiences failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// --- Instagram accounts (READ-ONLY): which IG identity is available ---
app.get("/api/meta/instagram", async (req, res) => {
  if (badMetaIds(res, { adSetId: req.query.adSetId })) return;
  try {
    res.json(await meta.instagramInfo(req.query.adSetId || DEFAULT_AD_SET.id));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Placements (READ-ONLY): the ad set's real targeted placements + the 3-size
// customization rules a push would build, with a coverage check. Verifies the
// asset_feed_spec fix before spending a live push. ?adSetId=&sizes=square,vertical ---
app.get("/api/meta/placements", async (req, res) => {
  if (badMetaIds(res, { adSetId: req.query.adSetId })) return;
  try {
    const sizes = req.query.sizes ? String(req.query.sizes).split(",").map((s) => s.trim()).filter(Boolean) : null;
    res.json(await meta.placementPlan(req.query.adSetId || DEFAULT_AD_SET.id, sizes));
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// --- Pages (READ-ONLY): diagnose which FB page a launch will use ---
app.get("/api/meta/pages", async (req, res) => {
  if (badMetaIds(res, { adSetId: req.query.adSetId })) return;
  try {
    res.json(await meta.pagesInfo(req.query.adSetId || DEFAULT_AD_SET.id));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Google Ads connection check (READ-ONLY) ---
app.get("/api/google/verify", async (_req, res) => {
  const result = await google.verify();
  res.status(result.ok ? 200 : 502).json(result);
});

// --- Google Ads config diagnostic (READ-ONLY, no secret values) ---
app.get("/api/google/diag", (_req, res) => {
  res.json(google.diagnose());
});

// --- Which customers the service account can actually access (READ-ONLY) ---
app.get("/api/google/accessible", async (_req, res) => {
  try {
    res.json({ accessible: await google.listAccessibleCustomers() });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

// --- YouTube video assets in PMax asset groups + Demand Gen ads (READ-ONLY) ---
app.get("/api/google/video-assets", async (_req, res) => {
  try {
    res.json(await google.listVideoAssets());
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

// --- Account tree with names (READ-ONLY): pick the right CUSTOMER/LOGIN ids ---
app.get("/api/google/tree", async (_req, res) => {
  try {
    res.json({ tree: await google.customerTree() });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

// --- Ad groups (READ-ONLY): pick the SEARCH ad group an RSA drops into ---
app.get("/api/google/adgroups", async (_req, res) => {
  if (!google.configured()) {
    return res.status(502).json({ error: "Google Ads credentials not configured." });
  }
  try {
    res.json({ adGroups: await google.listAdGroups(), defaultAdGroup: DEFAULT_AD_GROUP });
  } catch (err) {
    console.error("/api/google/adgroups failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

// --- Clone pickers (READ-ONLY): browse campaigns → ad groups → ads / keywords ---
app.get("/api/google/campaigns", async (_req, res) => {
  if (!google.configured()) return res.status(502).json({ error: "Google Ads credentials not configured." });
  try {
    res.json({ campaigns: await google.listCampaigns() });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

// PMax asset groups + assets with Google's performance labels (READ-ONLY).
app.get("/api/google/pmax/assets", async (req, res) => {
  if (!google.configured()) return res.status(502).json({ error: "Google Ads credentials not configured." });
  const { campaignId, from, to } = req.query;
  if (!campaignId || !from || !to) return res.status(400).json({ error: "campaignId, from and to (YYYY-MM-DD) are required" });
  try {
    res.json(await google.listPmaxAssets(campaignId, from, to));
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

app.get("/api/google/campaign/adgroups", async (req, res) => {
  if (!google.configured()) return res.status(502).json({ error: "Google Ads credentials not configured." });
  if (!req.query.campaignId) return res.status(400).json({ error: "campaignId is required" });
  try {
    res.json({ adGroups: await google.listAdGroups(req.query.campaignId) });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

app.get("/api/google/adgroup/ads", async (req, res) => {
  if (!google.configured()) return res.status(502).json({ error: "Google Ads credentials not configured." });
  if (!req.query.adGroupId) return res.status(400).json({ error: "adGroupId is required" });
  try {
    res.json({ ads: await google.listAdsInAdGroup(req.query.adGroupId) });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

app.get("/api/google/adgroup/keywords", async (req, res) => {
  if (!google.configured()) return res.status(502).json({ error: "Google Ads credentials not configured." });
  if (!req.query.adGroupId) return res.status(400).json({ error: "adGroupId is required" });
  try {
    res.json({ keywords: await google.listKeywords(req.query.adGroupId) });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

// --- Validate (READ-ONLY-ish): Google's validateOnly preflight for a launch.
// The Google analogue of /api/meta/placements — confirms the exact RSA operation
// will be accepted before an approval spends a real create. ?id=<launchId> ---
// --- Google: pause/enable ONE existing ad by id (not necessarily an app launch).
// For swapping RSAs in a full ad group: Google caps an ad group at 3 ENABLED
// RSAs, so a new launch lands PAUSED and the weakest incumbent has to be
// paused before the new one can be enabled. Body: { adGroupId, adId, status }.
// GET returns the live status. Both require the Graphed auth cookie like every
// other route; the write is a no-op (dryRun) unless the actuator is live.
app.get("/api/google/ad-status", async (req, res) => {
  try {
    res.json({ adId: String(req.query.adId), status: await google.adStatus(String(req.query.adId)) });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});
app.post("/api/google/ad-status", async (req, res) => {
  try {
    const { adGroupId, adId, status } = req.body || {};
    if (!adGroupId || !adId || !status) return res.status(400).json({ error: "adGroupId, adId and status are required" });
    const out = await google.setAdStatus(adGroupId, adId, status);
    res.json({ ...out, live: await google.adStatus(String(adId)) });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

app.get("/api/google/validate", async (req, res) => {
  try {
    const launch = await db.getLaunch(Number(req.query.id));
    if (!launch) return res.status(404).json({ error: "launch not found" });
    if (launch.channel !== "google") return res.status(400).json({ error: "not a google launch" });
    const pkg = { ...launch.package, adGroupId: launch.ad_set_id };
    res.json(await google.validateAd(pkg));
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

// --- Overview (READ-ONLY): spend + funnel per channel/range ---
app.get("/api/overview", async (req, res) => {
  const channelKey = CHANNELS[req.query.channel] ? req.query.channel : "meta";
  const channel = CHANNELS[channelKey];
  const range = RANGES[req.query.range] ? req.query.range : "30d";
  try {
    const data = await channel.overview(RANGES[range]);
    res.json({ channel: channel.label, channelKey, clickLabel: channel.clickLabel, range, ...data });
  } catch (err) {
    console.error(`/api/overview (${channelKey}/${range}) failed:`, err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- ROI (READ-ONLY): HubSpot pipeline/qualified/revenue for a channel ---
app.get("/api/roi", async (req, res) => {
  const channelKey = hubspot.CHANNEL_DETAIL[req.query.channel] ? req.query.channel : "meta";
  const range = RANGES[req.query.range] ? req.query.range : "30d";
  try {
    const roi = await hubspot.roiForChannel(channelKey, range);
    res.json({ channelKey, range, roi });
  } catch (err) {
    console.error(`/api/roi (${channelKey}/${range}) failed:`, err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Deals (READ-ONLY): deals sourced by a channel within the timeframe ---
// Every deal behind any ROI tile — created (create date), qualified (qualified
// date) or won/lost (close date) in range. Rendered as the table at the bottom
// of each channel.
app.get("/api/deals", async (req, res) => {
  const channelKey = hubspot.CHANNEL_DETAIL[req.query.channel] ? req.query.channel : "meta";
  const range = RANGES[req.query.range] ? req.query.range : "30d";
  try {
    const deals = await hubspot.dealsForChannel(channelKey, range);
    res.json({ channelKey, range, deals });
  } catch (err) {
    console.error(`/api/deals (${channelKey}/${range}) failed:`, err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Launches: create (pending) ---
// channel === "google": { channel:"google", name, headlines:[…≥3], descriptions:[…≥2],
//                         link, path1?, path2?, adGroupId? } — a Responsive Search Ad.
// channel === "meta" (default): { name, imageKey|imageKeys (storage) or imageUrl|images (legacy),
//                         primaryText, headline, description, link, cta, adSetId? }.

// --- Creative upload: hand back presigned PUT URLs -------------------------
// The client (local stage tool, or later the dashboard's Creative library) asks
// for one upload URL per image, PUTs the bytes straight to object storage, then
// sends the returned KEY(s) back in the launch package. Credentials never leave
// the server. Body: { name, sizes: ["square",...], contentType? } OR { name, contentType? }
// for a single image. Returns { uploads: [{ size, key, uploadUrl }] }.
app.post("/api/creative/upload-url", async (req, res) => {
  try {
    if (!storage.configured()) {
      return res.status(503).json({ error: "object storage not configured in this runtime" });
    }
    const b = req.body || {};
    const name = b.name || "creative";
    const contentType = b.contentType || "image/png";
    if (!isMediaContentType(contentType)) return res.status(400).json({ error: "contentType must be image/* or video/*" });
    const ext = (contentType.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
    // sizes optional — a single image uses [""] (no size suffix in the key).
    const sizes = Array.isArray(b.sizes) && b.sizes.length ? b.sizes : [""];
    const uploads = [];
    for (const size of sizes) {
      const key = storage.keyFor({ name, size, ext });
      const uploadUrl = await storage.presignPut(key, contentType);
      uploads.push({ size: size || null, key, uploadUrl });
    }
    res.json({ uploads });
  } catch (err) {
    console.error("/api/creative/upload-url failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Creative library --------------------------------------------------------
// The central store creative agents (and backfill) write to, and the
// dashboard Creative library reads. A creative sits at status 'stored' until it's
// pushed to a platform (spawns a launch) or sent to a designer for polish.

// List (optional ?status= &source= &channel=). ?for=fatigue returns the trimmed
// recent set the editor agent uses to avoid near-duplicate / ad-fatigue creatives.
app.get("/api/creatives", async (req, res) => {
  try {
    if (req.query.for === "fatigue") {
      return res.json({ creatives: await db.recentCreativesForFatigue(Number(req.query.limit) || 40) });
    }
    // Diversity ledger: recent design/message fingerprints for the novelty gate.
    if (req.query.for === "fingerprints") {
      return res.json({ fingerprints: await db.recentFingerprints(Number(req.query.days) || 30) });
    }
    const creatives = await db.listCreatives({
      status: req.query.status,
      source: req.query.source,
      channel: req.query.channel,
      runSlug: req.query.run_slug || req.query.run,
      limit: Number(req.query.limit) || 200,
    });
    res.json({ creatives });
  } catch (err) {
    console.error("/api/creatives failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

app.get("/api/creatives/:id", async (req, res) => {
  try {
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    res.json(c);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Ingest a creative into the library. Used by a creative agent / bin/stage-creative.js (after
// it has generated + stored images) and by the backfill. Images should already be
// in object storage (pass image_key / image_keys); copy/audience/angle/editor are
// the structured metadata that make the library queryable.
app.post("/api/creatives", async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: "name is required" });
    if (badKeys(res, { image_key: b.image_key, image_keys: b.image_keys, video_keys: b.video_keys, "meta.source_key": (b.meta || {}).source_key })) return;
    const ingestLink = withResolvedLink(b.copy);
    if (ingestLink.autofilled || ingestLink.replaced) {
      console.warn(
        `POST /api/creatives "${b.name}": ${ingestLink.replaced
          ? `BANNED destination ${b.copy.link} replaced with`
          : "no copy.link — backstopped to"} ${ingestLink.copy.link}. ` +
          "The producing run should choose a landing page on purpose."
      );
    }
    const c = await db.createCreative({
      source: b.source || "agent",
      run_date: b.run_date || null,
      run_slug: b.run_slug || null,
      channel: b.channel || "meta",
      name: slugName(b.name),
      status: b.status || "stored",
      rank: b.rank ?? null,
      built: Boolean(b.built),
      audience: b.audience || null,
      angle: b.angle || null,
      // Normalize at INGEST so the stored record is push-ready. Producers (the
      // creative agents) sometimes emit copy without `link`; catching it
      // here beats failing at push time, long after the run finished.
      copy: ingestLink.copy || null,
      image_key: b.image_key || null,
      image_keys: b.image_keys || null,
      media_type: b.media_type === "video" ? "video" : "image",
      video_keys: b.video_keys || null,
      editor: b.editor || null,
      fingerprint: b.fingerprint || null,
      design_url: b.design_url || null,
      // Record WHY the link looks the way it does, so a backstopped destination is
      // visibly an unmade decision rather than a scored one.
      meta:
        ingestLink.autofilled || ingestLink.replaced
          ? { ...(b.meta || {}), linkBackstopped: { was: (b.copy || {}).link || null, reason: ingestLink.replaced ? "banned" : "missing" } }
          : b.meta || null,
    });
    // The HTML the images were rendered from — what makes the creative editable
    // in the library's editor. Optional; a failure here must not lose the ingest.
    let created = c;
    if (b.source_html) {
      try {
        created = await db.updateCreative(c.id, { meta: { source_key: await editor.putSource(c, String(b.source_html)) } });
      } catch (e) {
        console.warn(`POST /api/creatives #${c.id}: source_html not stored: ${e.message}`);
      }
    }
    res.status(201).json({ creative: created });
  } catch (err) {
    console.error("POST /api/creatives failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Patch a creative (status, editor verdict, design_url, copy edits, etc.).
app.patch("/api/creatives/:id", async (req, res) => {
  try {
    const b = req.body || {};
    if (badKeys(res, { image_key: b.image_key, image_keys: b.image_keys, video_keys: b.video_keys, "meta.source_key": (b.meta || {}).source_key })) return;
    const c = await db.updateCreative(Number(req.params.id), b);
    if (!c) return res.status(404).json({ error: "not found" });
    res.json({ creative: c });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.delete("/api/creatives/:id", async (req, res) => {
  try {
    const ok = await db.deleteCreative(Number(req.params.id));
    res.json({ deleted: ok ? Number(req.params.id) : null });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Push a library creative into the launch pipeline: builds a Meta launch package
// from its copy + stored image key(s), creates a pending_approval launch, and
// links them. The ad still goes through the normal approve gate before it spends.
//
// RE-PUSHABLE by design: an already-pushed creative can be pushed again — into new
// ad sets, or into the same ones after a launch failed. Each push is its own launch
// row; launch_id tracks the latest and meta.launches keeps the full history.

// Storage keys for a creative's launch package. A square-only creative (the 9:16 /
// 1.91:1 resizes are optional and often pending) must ride as a SINGLE image —
// imageKeys is the 3-size placement-customization path and needs 2+ sizes.
function creativeImages(c) {
  // Video creatives push their mp4s; image_keys on them are only poster frames.
  if (c.media_type === "video") {
    const vk = c.video_keys && typeof c.video_keys === "object" ? c.video_keys : {};
    const sizes = ["square", "vertical", "horizontal"].filter((k) => vk[k]);
    const missing = ["square", "vertical", "horizontal"].filter((k) => !sizes.includes(k));
    return { mediaType: "video", videoKeys: vk, imageKey: null, imageKeys: null, sizes, missing };
  }
  const keys = c.image_keys && typeof c.image_keys === "object" ? c.image_keys : null;
  const sizes = keys ? ["square", "vertical", "horizontal"].filter((k) => keys[k]) : [];
  const missing = ["square", "vertical", "horizontal"].filter((k) => !sizes.includes(k));
  return sizes.length >= 2
    ? { imageKey: c.image_key || null, imageKeys: keys, sizes, missing }
    : { imageKey: c.image_key || (sizes.length === 1 ? keys[sizes[0]] : null), imageKeys: null, sizes, missing };
}
app.post("/api/creatives/:id/push", async (req, res) => {
  try {
    const b = req.body || {};
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    if (c.channel && c.channel !== "meta") {
      return res.status(400).json({ error: "only Meta image creatives can be pushed from the library today" });
    }
    const isVideo = c.media_type === "video";
    if (isVideo ? !c.video_keys : (!c.built || (!c.image_key && !c.image_keys))) {
      return res.status(400).json({ error: isVideo ? "video creative has no stored videos" : "creative has no built image yet (scouted briefs must be built first)" });
    }
    // primaryText is the one field nothing can invent — a creative without it is
    // genuinely unpushable. A missing or BANNED link is backstopped here (older
    // library rows predate the ingest-time normalization) rather than blocking.
    const resolved = withResolvedLink(c.copy || {});
    const copy = resolved.copy;
    if (!copy.primaryText) {
      return res.status(400).json({ error: "creative copy is missing primaryText" });
    }
    if (resolved.autofilled || resolved.replaced) {
      console.warn(
        `push creative#${c.id}: destination ${resolved.replaced ? "was BANNED" : "was missing"} ` +
          `(${(c.copy || {}).link || "none"}) → using ${copy.link}; it should have been scored.`
      );
    }
    // Targets: one creative can launch into MULTIPLE ad sets in a single approval.
    // Accept adSets:[{id,name}] (preferred), or a single adSetId (legacy), else default.
    let targets = Array.isArray(b.adSets) ? b.adSets.filter(t => t && t.id) : [];
    if (!targets.length && b.adSetId) targets = [{ id: b.adSetId, name: b.adSetName }];
    if (!targets.length && DEFAULT_AD_SET.id) targets = [{ id: DEFAULT_AD_SET.id, name: DEFAULT_AD_SET.name }];
    if (!targets.length) return res.status(400).json({ error: NO_AD_SET });
    if (badMetaIds(res, { adSets: targets.map((t) => String(t.id)) })) return;
    targets = targets.map(t => ({ adSetId: t.id, adSetName: t.name || (t.id === DEFAULT_AD_SET.id ? DEFAULT_AD_SET.name : t.id) }));
    const img = creativeImages(c);
    const pkg = {
      channel: "meta",
      name: slugName(c.name),
      imageKey: img.imageKey,
      imageKeys: img.imageKeys,
      ...(isVideo ? { mediaType: "video", videoKeys: img.videoKeys } : {}),
      imageUrl: null,
      images: null,
      primaryText: copy.primaryText,
      headline: copy.headline || null,
      description: copy.description || null,
      link: copy.link,
      // Every hand-built video ad runs Sign up; image ads keep their old default.
      cta: copy.cta || (isVideo ? "Sign up" : "LEARN_MORE"),
      // targets[] drives the fan-out; adSetId/adSetName mirror the first for
      // back-compat with single-target code paths + display.
      targets,
      adSetId: targets[0].adSetId,
      adSetName: targets[0].adSetName,
      sourceCreativeId: c.id,
    };
    const launch = await db.createLaunch({ channel: "meta", adSetId: targets[0].adSetId, package: pkg });
    const rePush = Boolean(c.launch_id);
    await db.addEvent(launch.id, {
      actor: "system",
      action: "created",
      detail: { fromCreative: c.id, targets: targets.length, rePush, previousLaunchId: c.launch_id || null },
    });
    // Push history rides on the creative (last 20) so the library can show where
    // this creative has already been sent and not silently overwrite the trail.
    const history = Array.isArray((c.meta || {}).launches) ? c.meta.launches.slice(-19) : [];
    history.push({ launchId: launch.id, at: new Date().toISOString(), adSets: targets.map((t) => t.adSetName || t.adSetId) });
    // Write a derived link back onto the creative (copy is a MERGE patch) so the
    // library row matches what was actually pushed instead of re-deriving forever.
    const patch = { status: "pushed", launch_id: launch.id, meta: { launches: history } };
    if (resolved.autofilled || resolved.replaced) {
      patch.copy = { link: copy.link };
      patch.meta.linkBackstopped = { was: (c.copy || {}).link || null, reason: resolved.replaced ? "banned" : "missing" };
    }
    const updated = await db.updateCreative(c.id, patch);
    // Size coverage in the response (and the log) so a non-UI caller sees it too — a
    // 1-of-3 push is legal but should never be invisible.
    if (img.missing.length) {
      console.warn(`push creative#${c.id}: only ${img.sizes.join("+") || "?"} — missing ${img.missing.join("+")}; square will be cropped into those placements`);
    }
    res.status(201).json({
      launch, creative: updated, rePush, actuatorLive: meta.live(),
      sizes: { have: img.sizes, missing: img.missing, complete: img.missing.length === 0 },
    });
  } catch (err) {
    console.error("/api/creatives/:id/push failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Record that a creative was sent out for human design polish (stores the
// design link + flips status).
app.post("/api/creatives/:id/design", async (req, res) => {
  try {
    const b = req.body || {};
    const c = await db.updateCreative(Number(req.params.id), {
      status: "in_design",
      design_url: b.design_url || null,
    });
    if (!c) return res.status(404).json({ error: "not found" });
    res.json({ creative: c });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Editor: light edits in-app, then launch ------------------------------------
// See src/editor.js. Creatives with source HTML (meta.source_key) are edited at the
// source and re-rendered at all 3 sizes; older ones without it get an AI image
// edit per size. Every save snapshots the previous images/source/copy into
// meta.versions so a bad edit is one click to undo.

// The creative generator (and the backfill) attach the HTML a creative was rendered from.
app.put("/api/creatives/:id/source", async (req, res) => {
  try {
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    const html = String((req.body || {}).html || "");
    if (!html) return res.status(400).json({ error: "html is required" });
    const key = await editor.putSource(c, html);
    const updated = await db.updateCreative(c.id, { meta: { source_key: key } });
    res.json({ creative: updated, source_key: key });
  } catch (err) {
    console.error("PUT /api/creatives/:id/source failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

app.get("/api/creatives/:id/source", async (req, res) => {
  try {
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    const html = await editor.getSource(c);
    if (!html) return res.status(404).json({ editable: false, error: "no source HTML for this creative" });
    res.json({ editable: true, html });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Claude applies a plain-English instruction to the source (and/or the copy).
// Nothing is saved — the editor previews the result; Save commits it.
app.post("/api/creatives/:id/edit/ai", async (req, res) => {
  try {
    const b = req.body || {};
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    const instruction = String(b.instruction || "").trim();
    const comments = cleanComments(b.comments);
    if (!instruction && !comments.length) return res.status(400).json({ error: "add an instruction or pin a comment on the ad" });
    const html = b.html || (await editor.getSource(c));
    if (!html) return res.status(400).json({ error: "no source HTML — use the image edit instead" });
    // Let Claude SEE the ad: every size that carries a pin (pins drawn on), else the
    // square. A failed render just means text-only.
    const shotSizes = comments.length ? [...new Set(comments.map((p) => p.size))] : ["square"];
    const screenshots = [];
    for (const size of shotSizes) {
      const pins = comments.filter((p) => p.size === size);
      try {
        screenshots.push({ label: `${size}${pins.length ? ` with pins ${pins.map((p) => p.n).join(", ")}` : ""}`, png: (await editor.renderSize(pins.length ? editor.withPins(html, pins) : html, editor.SIZES[size])).png });
      } catch (e) { console.warn(`edit/ai ${size} screenshot skipped:`, e.message); }
    }
    const out = await editor.aiEdit({ html, copy: b.copy || c.copy || {}, instruction, comments, screenshots });
    res.json(out);
  } catch (err) {
    console.error("/api/creatives/:id/edit/ai failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Pinned comments from the editor: [{n, size, x, y, comment, target:{tag,cls,text}}].
function cleanComments(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => p && editor.SIZES[p.size] && String(p.comment || "").trim())
    .slice(0, 20)
    .map((p, i) => ({
      n: Number(p.n) || i + 1,
      size: p.size,
      x: Math.max(0, Math.min(editor.SIZES[p.size].w, Number(p.x) || 0)),
      y: Math.max(0, Math.min(editor.SIZES[p.size].h, Number(p.y) || 0)),
      comment: String(p.comment).trim().slice(0, 500),
      target: p.target && typeof p.target === "object"
        ? { tag: String(p.target.tag || "").slice(0, 20), cls: String(p.target.cls || "").slice(0, 80), text: String(p.target.text || "").slice(0, 160) }
        : null,
    }));
}

// Image edits take ~75s per size, longer than a request should hang, so they run
// as in-memory jobs the editor polls. Results are staged in storage as drafts;
// Save is what points the creative at them.
const editJobs = new Map();
app.post("/api/creatives/:id/edit/image", async (req, res) => {
  try {
    const b = req.body || {};
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    // No DOM to point at on an image, so pins become positional text.
    const comments = cleanComments(b.comments);
    const where = (p) => {
      const { w, h } = editor.SIZES[p.size];
      const fx = p.x / w, fy = p.y / h;
      return `${fy < 0.33 ? "top" : fy > 0.66 ? "bottom" : "middle"}-${fx < 0.33 ? "left" : fx > 0.66 ? "right" : "center"} of the ad (about ${Math.round(fx * 100)}% across, ${Math.round(fy * 100)}% down)`;
    };
    const instruction = [String(b.instruction || "").trim(), ...comments.map((p) => `At the ${where(p)}: ${p.comment}`)].filter(Boolean).join("\n");
    if (!instruction) return res.status(400).json({ error: "add an instruction or pin a comment on the ad" });
    // Edit the draft if there is one (chained edits), else the live images.
    const current = b.from && typeof b.from === "object" ? b.from : (c.image_keys || (c.image_key ? { square: c.image_key } : {}));
    const sizes = Object.keys(editor.SIZES).filter((s) => current[s] && badStorageKey(current[s]) === null);
    if (!sizes.length) return res.status(400).json({ error: "creative has no images to edit" });
    const id = `ej_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const job = { id, status: "running", startedAt: Date.now(), sizes, result: null, error: null };
    editJobs.set(id, job);
    (async () => {
      try {
        const keys = {};
        await Promise.all(sizes.map(async (size) => {
          const png = await editor.imageEdit({ imageUrl: await storage.presignGet(current[size], 3600), instruction, size });
          const key = storage.keyFor({ name: c.name, size: `${size}-draft`, ext: "png" });
          await storage.putObject(key, png, "image/png");
          keys[size] = key;
        }));
        job.result = { image_keys: keys };
        job.status = "ready";
      } catch (e) {
        console.error(`image edit job ${id} failed:`, e.message);
        job.error = e.message;
        job.status = "failed";
      }
      setTimeout(() => editJobs.delete(id), 60 * 60 * 1000);
    })();
    res.status(202).json({ jobId: id, sizes });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});
app.get("/api/edit-jobs/:id", (req, res) => {
  const job = editJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "job not found (the service may have restarted — run the edit again)" });
  res.json(job);
});

// Commit an edit. Body: { html?, image_keys?, copy? }. `html` → render the 3 sizes
// from it and store it as the new source; `image_keys` → adopt image-edit drafts;
// `copy` → merged into the copy. Previous state goes onto meta.versions.
app.post("/api/creatives/:id/edit/save", async (req, res) => {
  try {
    const b = req.body || {};
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    const m = c.meta || {};
    const patch = {};
    let renderErrors = [];
    if (b.html) {
      const renders = await editor.renderAll(b.html);
      const keys = {};
      for (const [size, r] of Object.entries(renders)) {
        keys[size] = storage.keyFor({ name: c.name, size, ext: "png" });
        await storage.putObject(keys[size], r.png, "image/png");
        renderErrors = renderErrors.concat(r.errors.map((e) => `${size}: ${e}`));
      }
      patch.image_keys = keys;
      patch.image_key = keys.square;
      patch.meta = { source_key: await editor.putSource(c, b.html) };
    } else if (b.image_keys && typeof b.image_keys === "object") {
      const keys = { ...(c.image_keys || {}) };
      for (const s of Object.keys(editor.SIZES)) {
        if (!b.image_keys[s]) continue;
        if (badStorageKey(b.image_keys[s]) !== null) return res.status(400).json({ error: `bad key for ${s}` });
        keys[s] = b.image_keys[s];
      }
      patch.image_keys = keys;
      patch.image_key = keys.square || c.image_key;
    }
    if (b.copy && typeof b.copy === "object") {
      const copy = {};
      for (const k of ["primaryText", "headline", "description", "cta", "link"]) if (typeof b.copy[k] === "string") copy[k] = b.copy[k];
      if (Object.keys(copy).length) patch.copy = copy;
    }
    if (!Object.keys(patch).length) return res.status(400).json({ error: "nothing to save" });
    const versions = Array.isArray(m.versions) ? m.versions.slice(-9) : [];
    versions.push({ at: new Date().toISOString(), image_key: c.image_key, image_keys: c.image_keys, source_key: m.source_key || null, copy: c.copy });
    patch.meta = { ...(patch.meta || {}), versions, editedAt: new Date().toISOString() };
    // An in-design creative that's been edited here is ready to launch again.
    if (c.status === "in_design") patch.status = "stored";
    const updated = await db.updateCreative(c.id, patch);
    res.json({ creative: updated, renderErrors });
  } catch (err) {
    console.error("/api/creatives/:id/edit/save failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Undo the last save: restore the snapshot on top of meta.versions.
app.post("/api/creatives/:id/edit/revert", async (req, res) => {
  try {
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    const versions = Array.isArray((c.meta || {}).versions) ? c.meta.versions.slice() : [];
    const prev = versions.pop();
    if (!prev) return res.status(400).json({ error: "no earlier version to restore" });
    const updated = await db.updateCreative(c.id, {
      image_key: prev.image_key || null,
      image_keys: prev.image_keys || null,
      copy: prev.copy || {},
      meta: { versions, source_key: prev.source_key || null, editedAt: new Date().toISOString() },
    });
    res.json({ creative: updated });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Serve a creative's stored image to the dashboard by 302-redirecting to a fresh
// short-lived presigned URL — so a plain <img src> works without exposing keys or
// credentials. ?size=square|vertical|horizontal (defaults to the single image).
app.get("/api/creatives/:id/image", async (req, res) => {
  try {
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).send("not found");
    const size = req.query.size;
    const key = size && c.image_keys ? c.image_keys[size] : (c.image_key || (c.image_keys && (c.image_keys.square || Object.values(c.image_keys)[0])));
    if (!key) return res.status(404).send("no image");
    if (!storage.configured()) return res.status(503).send("storage not configured");
    res.redirect(302, await storage.presignGet(key));
  } catch (err) {
    res.status(502).send(err.message);
  }
});

// Render any stored creative image by KEY — 302 → a fresh presigned GET. The
// approval card needs this: since the storage migration a launch package carries
// object KEYS (not URLs), so the card showed "No image attached" for every ad and
// you approved a push you couldn't see. Keyed rather than by-creative-id so the
// thumbnail is exactly the object the launch will upload to Meta.
app.get("/api/storage/image", async (req, res) => {
  try {
    const key = String(req.query.key || "");
    // Only ever serve our own creative / reference objects, never an arbitrary
    // bucket path. `references/` covers harvested + dropped swipe-file media.
    if (!key || badStorageKey(key) !== null) return res.status(400).send("bad key");
    if (!storage.configured()) return res.status(503).send("storage not configured");
    res.redirect(302, await storage.presignGet(key));
  } catch (err) {
    res.status(502).send(err.message);
  }
});

// Public presigned image URL for out-of-app rendering (a chat digest can post
// these so the square creatives unfurl inline — the /image 302 sits behind the
// app's auth gateway and won't render for a chat app's fetcher). The storage
// backend caps presigned expiry at 1 hour, so that's the max here; chat apps
// fetch + cache the image at post time, so the preview persists past expiry.
app.get("/api/creatives/:id/image-url", async (req, res) => {
  try {
    const c = await db.getCreative(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "not found" });
    const size = req.query.size;
    const key = size && c.image_keys ? c.image_keys[size] : (c.image_key || (c.image_keys && (c.image_keys.square || Object.values(c.image_keys)[0])));
    if (!key) return res.status(404).json({ error: "no image" });
    if (!storage.configured()) return res.status(503).json({ error: "storage not configured" });
    const expires = Math.min(Number(req.query.expires) || 3600, 3600); // backend cap = 1h
    res.json({ url: await storage.presignGet(key, expires), key, size: size || "square", expiresIn: expires });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// The marketer's taste rail on our OWN creatives (weekly review). A verdict in
// prose is lost; structured here it feeds the creative generator's vocabulary and
// anti-pattern list alongside the external references.
app.post("/api/creatives/:id/rate", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    const { rating, note } = req.body || {};
    if (rating && !["good", "bad"].includes(rating)) {
      return res.status(400).json({ error: "rating must be 'good', 'bad', or null to clear" });
    }
    const c = await db.rateCreative(id, { rating: rating || null, note });
    if (!c) return res.status(404).json({ error: "not found" });
    res.json({ creative: c });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// =============================================================================
// REFERENCE LIBRARY (the "swipe file") — external creative vocabulary.
//
// Why this exists: the creative generator's design vocabulary was CLOSED, so the editor's
// 30-day collision gate progressively squeezed every run into the leftover
// combinations and everything converged on the house style. These routes let the
// vocabulary grow from outside — harvested / dropped ads, structurally extracted,
// rated by the marketer, promoted into the sanctioned set.
// =============================================================================

// Presigned PUT for reference media. Singular path (like /api/creative/upload-url)
// so it can never be shadowed by the /api/references/:id route.
// Body: { name, contentType?, kind? } → { key, uploadUrl }
app.post("/api/reference/upload-url", async (req, res) => {
  try {
    if (!storage.configured()) {
      return res.status(503).json({ error: "object storage not configured in this runtime" });
    }
    const b = req.body || {};
    const contentType = b.contentType || "image/png";
    if (!isMediaContentType(contentType)) return res.status(400).json({ error: "contentType must be image/* or video/*" });
    const ext = (contentType.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
    const key = storage.keyFor({
      prefix: "references",
      name: b.name || "reference",
      size: b.kind && b.kind !== "image" ? b.kind : "",
      ext,
    });
    res.json({ key, uploadUrl: await storage.presignPut(key, contentType) });
  } catch (err) {
    console.error("/api/reference/upload-url failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// THE endpoint the creative generator reads before assigning designs: the live
// sanctioned vocabulary, the rated-good inspiration pool, and the anti-patterns.
app.get("/api/vocabulary", async (req, res) => {
  try {
    res.json(await db.vocabulary({ days: Number(req.query.days) || 120 }));
  } catch (err) {
    console.error("/api/vocabulary failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// The Friday review queue — unrated references AND unrated creatives from the last
// `days`, in one pass. Weekly by design; this is not a daily prompt.
app.get("/api/review-queue", async (req, res) => {
  try {
    res.json(await db.reviewQueue({ days: Number(req.query.days) || 9 }));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Diversity/entropy report over the recent ledger. Makes sameness a reviewer
// would catch by eye measurable — `collapsing` names the axes where one value has taken
// over (the "three greens, still samey" failure, as data).
app.get("/api/entropy", async (req, res) => {
  try {
    res.json(await db.creativeEntropy({ days: Number(req.query.days) || 90 }));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Reference sources (the stage-gated brand pool) -------------------------
// Growth stage is a GUIDELINE, not a gate: weight/stage_fit express fit softly so a
// later-stage or big consumer brand can still earn in on novelty.
app.get("/api/reference-sources", async (req, res) => {
  try {
    if (req.query.for === "harvest") {
      return res.json({
        sources: await db.sourcesDueForHarvest({
          staleDays: Number(req.query.stale_days) || 7,
          limit: Number(req.query.limit) || 40,
        }),
      });
    }
    const sources = await db.listSources({
      status: req.query.status,
      category: req.query.category,
      enabled: req.query.enabled === undefined ? undefined : req.query.enabled !== "false",
      limit: Number(req.query.limit) || 300,
    });
    res.json({ sources });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/api/reference-sources", async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: "name is required" });
    const source = await db.upsertSource({
      name: b.name,
      domain: b.domain || null,
      category: b.category || "ecom-saas",
      growth_stage: b.growth_stage || "unknown",
      stage_fit: b.stage_fit ?? null,
      // Never asserted from memory — the scout verifies stage against a citable
      // source, and stages move, so the timestamp matters.
      stage_verified_at: b.stage_verified_at || null,
      stage_source_url: b.stage_source_url || null,
      libraries: b.libraries || null,
      status: b.status || "active",
      weight: b.weight ?? 1.0,
      video_first: Boolean(b.video_first),
      enabled: b.enabled === undefined ? true : Boolean(b.enabled),
      notes: b.notes || null,
    });
    res.status(201).json({ source });
  } catch (err) {
    console.error("POST /api/reference-sources failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

app.patch("/api/reference-sources/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    const source = await db.updateSource(id, req.body || {});
    if (!source) return res.status(404).json({ error: "not found" });
    res.json({ source });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.delete("/api/reference-sources/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    res.json({ deleted: (await db.deleteSource(id)) ? id : null });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Style proposals (the vocabulary approval queue) ------------------------
// Rule: archetype/layout/texture/cta_style/small_element auto-approve on a
// rated-good reference (that's where the entropy is). bg_color/typeface wait for a human.
const AUTO_APPROVE_KINDS = new Set([
  "archetype", "layout", "texture", "cta_style", "small_element",
]);
const PROPOSAL_KINDS = new Set([...AUTO_APPROVE_KINDS, "bg_color", "typeface"]);

app.get("/api/style-proposals", async (req, res) => {
  try {
    res.json({
      proposals: await db.listProposals({
        status: req.query.status,
        kind: req.query.kind,
        limit: Number(req.query.limit) || 300,
      }),
      autoApproveKinds: [...AUTO_APPROVE_KINDS],
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/api/style-proposals", async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.kind || !b.value) return res.status(400).json({ error: "kind and value are required" });
    if (!PROPOSAL_KINDS.has(b.kind)) {
      return res.status(400).json({ error: `kind must be one of: ${[...PROPOSAL_KINDS].join(", ")}` });
    }
    const auto = AUTO_APPROVE_KINDS.has(b.kind);
    const proposal = await db.upsertProposal({
      kind: b.kind,
      value: b.value,
      label: b.label || null,
      spec: b.spec || null,
      rationale: b.rationale || null,
      reference_id: b.reference_id || null,
      auto,
      // Composition vocabulary lands live immediately; palette/type waits for a human.
      status: auto ? "approved" : "pending",
    });
    res.status(201).json({ proposal, autoApproved: auto });
  } catch (err) {
    console.error("POST /api/style-proposals failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

app.delete("/api/style-proposals/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    res.json({ deleted: (await db.deleteProposal(id)) ? id : null });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/api/style-proposals/:id/decide", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    const status = (req.body || {}).status;
    if (!["approved", "rejected", "retired"].includes(status)) {
      return res.status(400).json({ error: "status must be approved|rejected|retired" });
    }
    const proposal = await db.decideProposal(id, status);
    if (!proposal) return res.status(404).json({ error: "not found" });
    res.json({ proposal });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- References --------------------------------------------------------------

app.get("/api/references", async (req, res) => {
  try {
    const references = await db.listReferences({
      status: req.query.status,
      rating: req.query.rating,
      unrated: req.query.unrated === "true",
      channel: req.query.channel,
      mediaType: req.query.media_type,
      origin: req.query.origin,
      runSlug: req.query.run_slug || req.query.run,
      category: req.query.category,
      sourceId: req.query.source_id ? Number(req.query.source_id) : undefined,
      limit: Number(req.query.limit) || 200,
    });
    res.json({ references });
  } catch (err) {
    console.error("/api/references failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Ingest a reference. Used by the /swipe-file harvester (media already in storage)
// and by the dashboard's paste/URL intake. Re-posting a platform ad id we've already
// seen advances last_seen/run_days instead of duplicating — that longevity is our
// proxy for "this creative is working for them".
app.post("/api/references", async (req, res) => {
  try {
    const b = req.body || {};
    // frame_keys alone is valid media: a sampled video reference often has no
    // poster still stored, just the Playwright-grabbed frames.
    const hasFrames = Array.isArray(b.frame_keys) && b.frame_keys.length > 0;
    if (badKeys(res, { image_key: b.image_key, video_key: b.video_key, frame_keys: b.frame_keys })) return;
    if (!b.image_key && !b.video_key && !hasFrames && !b.permalink) {
      return res.status(400).json({
        error: "one of image_key, video_key, frame_keys or permalink is required",
      });
    }
    const reference = await db.upsertReference({
      source_id: b.source_id || null,
      brand: b.brand || null,
      origin: b.origin || "harvest",
      channel: b.channel || null,
      external_ad_id: b.external_ad_id || null,
      permalink: b.permalink || null,
      media_type: b.media_type || "image",
      image_key: b.image_key || null,
      video_key: b.video_key || null,
      frame_keys: b.frame_keys || null,
      duration_s: b.duration_s ?? null,
      ad_copy: b.ad_copy || null,
      first_seen: b.first_seen || null,
      last_seen: b.last_seen || null,
      run_days: b.run_days ?? null,
      extraction: b.extraction || null,
      // Pasted/dropped media arrives PRE-RATED good — people only drop ads they
      // like. Harvested media arrives unrated and waits for the weekly review queue.
      rating: b.rating || null,
      rating_note: b.rating_note || null,
      rated_at: b.rating ? new Date().toISOString() : null,
      tags: b.tags || null,
      stage_at_harvest: b.stage_at_harvest || null,
      run_slug: b.run_slug || null,
      status: b.status || (b.rating ? "rated" : "new"),
      meta: b.meta || null,
    });
    res.status(201).json({ reference });
  } catch (err) {
    console.error("POST /api/references failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Drop a link to an ad you liked. A direct image URL is fetched + stored right now;
// anything else (a Meta ad library permalink, a TikTok/LinkedIn ad, a post) is
// RECORDED and left for the weekly /swipe-file run to resolve, since scraping those
// needs the skill's browser stack rather than the web service.
// The fetch goes through src/safe_fetch.js: public http(s) hosts on 80/443 only,
// every redirect re-checked, 15 MB cap, and the answer must be an image.
app.post("/api/references/from-url", async (req, res) => {
  try {
    const url = String((req.body || {}).url || "").trim();
    if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: "a http(s) url is required" });
    const note = (req.body || {}).note || null;
    const brand = (req.body || {}).brand || null;
    const isDirectImage = /\.(png|jpe?g|webp|gif)(\?|$)/i.test(url);
    let imageKey = null;
    let fetchError = null;

    if (isDirectImage && storage.configured()) {
      try {
        const resp = await safeFetchImage(url, { maxBytes: 15 * 1024 * 1024 });
        const contentType = resp.contentType;
        const ext = (contentType.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "").slice(0, 10) || "png";
        imageKey = storage.keyFor({ prefix: "references", name: brand || "swipe-drop", ext });
        await storage.putObject(imageKey, resp.body, contentType);
      } catch (err) {
        fetchError = err.message; // fall through: keep the URL, let the skill retry
      }
    }

    const reference = await db.upsertReference({
      brand,
      origin: "swipe-url",
      permalink: url,
      media_type: /\.(mp4|mov|webm)(\?|$)/i.test(url) ? "video" : "image",
      image_key: imageKey,
      rating: "good",            // the reviewer only drops ads they like — pre-rated
      rating_note: note,
      rated_at: new Date().toISOString(),
      status: "rated",
      // Unresolved links carry a flag so the weekly run knows to go fetch + extract.
      meta: imageKey ? { fetched: true } : { needsResolve: true, fetchError },
    });
    res.status(201).json({ reference, resolved: Boolean(imageKey) });
  } catch (err) {
    console.error("POST /api/references/from-url failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

app.get("/api/references/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    const reference = await db.getReference(id);
    if (!reference) return res.status(404).json({ error: "not found" });
    res.json(reference);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.patch("/api/references/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    const rb = req.body || {};
    if (badKeys(res, { image_key: rb.image_key, video_key: rb.video_key, frame_keys: rb.frame_keys })) return;
    const reference = await db.updateReference(id, rb);
    if (!reference) return res.status(404).json({ error: "not found" });
    res.json({ reference });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// The reviewer's verdict + the WHY. The note is the valuable half: rated-bad notes become
// the anti-pattern list the editor checks, which is signal we never captured before.
app.post("/api/references/:id/rate", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    const { rating, note } = req.body || {};
    if (rating && !["good", "bad"].includes(rating)) {
      return res.status(400).json({ error: "rating must be 'good', 'bad', or null to clear" });
    }
    const reference = await db.rateReference(id, { rating: rating || null, note });
    if (!reference) return res.status(404).json({ error: "not found" });
    res.json({ reference });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.delete("/api/references/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "bad id" });
    res.json({ deleted: (await db.deleteReference(id)) ? id : null });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Thumbnail for a reference — 302 → fresh presigned GET so a plain <img> works.
// ?frame=N serves a sampled video frame (Playwright seeks + screenshots the mp4;
// there is no ffmpeg on this machine).
app.get("/api/references/:id/image", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).send("bad id");
    const r = await db.getReference(id);
    if (!r) return res.status(404).send("not found");
    const frames = Array.isArray(r.frame_keys) ? r.frame_keys : [];
    const frameIdx = req.query.frame !== undefined ? Number(req.query.frame) : null;
    const key = frameIdx !== null && frames.length
      ? frames[Math.max(0, Math.min(frames.length - 1, frameIdx))]
      : r.image_key || frames[0] || null;
    if (!key) return res.status(404).send("no image");
    if (!storage.configured()) return res.status(503).send("storage not configured");
    res.redirect(302, await storage.presignGet(key));
  } catch (err) {
    res.status(502).send(err.message);
  }
});

app.post("/api/launch", async (req, res) => {
  try {
    const b = req.body || {};
    const channel = b.channel === "google" ? "google" : "meta";

    // Google clone — re-create an existing ad / ad group elsewhere (Google has no
    // copy API). Not a creative launch: the copy comes from the source at push
    // time. ad_set_id stores the SOURCE container (the clone origin), like Meta.
    if (channel === "google" && b.type === "clone_ad") {
      if (!b.sourceAdGroupId || !b.sourceAdId || !b.destinationAdGroupId) {
        return res.status(400).json({ error: "clone_ad needs sourceAdGroupId, sourceAdId, and destinationAdGroupId" });
      }
      const pkg = {
        channel: "google",
        type: "clone_ad",
        sourceAdGroupId: b.sourceAdGroupId,
        sourceAdGroupName: b.sourceAdGroupName || null,
        sourceAdId: b.sourceAdId,
        sourceAdName: b.sourceAdName || null,
        destinationAdGroupId: b.destinationAdGroupId,
        destinationAdGroupName: b.destinationAdGroupName || null,
        destinationCampaignName: b.destinationCampaignName || null,
        newName: b.newName ? String(b.newName).trim() : null,
      };
      const launch = await db.createLaunch({ channel: "google", adSetId: b.sourceAdGroupId, package: pkg });
      await db.addEvent(launch.id, { actor: "system", action: "created" });
      return res.status(201).json({ launch, actuatorLive: google.live() });
    }

    if (channel === "google" && b.type === "clone_adgroup") {
      const adIds = Array.isArray(b.adIds) ? b.adIds.filter(Boolean) : [];
      if (!b.sourceAdGroupId || !b.destinationCampaignId || !b.newName) {
        return res.status(400).json({ error: "clone_adgroup needs sourceAdGroupId, destinationCampaignId, and newName" });
      }
      const pkg = {
        channel: "google",
        type: "clone_adgroup",
        sourceAdGroupId: b.sourceAdGroupId,
        sourceAdGroupName: b.sourceAdGroupName || null,
        sourceCampaignName: b.sourceCampaignName || null,
        destinationCampaignId: b.destinationCampaignId,
        destinationCampaignName: b.destinationCampaignName || null,
        // Ad-group names are human-readable — do NOT slug.
        newName: String(b.newName).trim(),
        includeKeywords: b.includeKeywords !== false,
        adIds,
      };
      const launch = await db.createLaunch({ channel: "google", adSetId: b.sourceAdGroupId, package: pkg });
      await db.addEvent(launch.id, { actor: "system", action: "created" });
      return res.status(201).json({ launch, actuatorLive: google.live() });
    }

    if (channel === "google") {
      const headlines = Array.isArray(b.headlines) ? b.headlines.filter(Boolean) : [];
      const descriptions = Array.isArray(b.descriptions) ? b.descriptions.filter(Boolean) : [];
      if (!b.name || !b.link || headlines.length < 3 || descriptions.length < 2) {
        return res.status(400).json({
          error: "google launch needs name, link, ≥3 headlines and ≥2 descriptions",
        });
      }
      const adGroupId = b.adGroupId || DEFAULT_AD_GROUP.id;
      if (!adGroupId) {
        return res.status(400).json({
          error: "no target ad group — pass adGroupId (or set GOOGLE_DEFAULT_AD_GROUP_ID)",
        });
      }
      const pkg = {
        channel: "google",
        name: slugName(b.name),
        headlines,
        descriptions,
        link: b.link,
        path1: b.path1 || null,
        path2: b.path2 || null,
        // Per-launch override: land PAUSED even under the ACTIVE-on-approve
        // default. Use for a first live test you want to inspect before it serves.
        paused: Boolean(b.paused),
        adGroupId,
        adGroupName: b.adGroupName || (adGroupId === DEFAULT_AD_GROUP.id ? DEFAULT_AD_GROUP.name : adGroupId),
      };
      // ad_set_id stores the generic target container (here the ad group id).
      const launch = await db.createLaunch({ channel: "google", adSetId: adGroupId, package: pkg });
      await db.addEvent(launch.id, { actor: "system", action: "created" });
      return res.status(201).json({ launch, actuatorLive: google.live() });
    }

    // Clone: duplicate a proven ad set, swapping the audience. Not a creative
    // launch — no image/copy required; the ads come from the source ad set.
    if (b.type === "clone_adset") {
      const include = Array.isArray(b.includeAudiences) ? b.includeAudiences.filter((a) => a && a.id) : [];
      if (!b.sourceAdSetId || !b.newName || !include.length) {
        return res.status(400).json({
          error: "clone needs sourceAdSetId, newName, and ≥1 includeAudiences [{id,name}]",
        });
      }
      if (badMetaIds(res, {
        sourceAdSetId: String(b.sourceAdSetId),
        targetCampaignId: b.targetCampaignId ? String(b.targetCampaignId) : null,
        includeAudiences: include.map((a) => String(a.id)),
        excludeAudiences: (Array.isArray(b.excludeAudiences) ? b.excludeAudiences : []).filter((a) => a && a.id).map((a) => String(a.id)),
        adIds: (Array.isArray(b.adIds) ? b.adIds : []).filter(Boolean).map(String),
      })) return;
      const pkg = {
        channel: "meta",
        type: "clone_adset",
        sourceAdSetId: b.sourceAdSetId,
        sourceAdSetName: b.sourceAdSetName || null,
        targetCampaignId: b.targetCampaignId || null,
        targetCampaignName: b.targetCampaignName || null,
        // Ad-set names are human-readable (mirror the audience) — do NOT slug.
        newName: String(b.newName).trim(),
        includeAudiences: include,
        excludeAudiences: Array.isArray(b.excludeAudiences) ? b.excludeAudiences.filter((a) => a && a.id) : [],
        dailySpendCap: b.dailySpendCap || null,
        dailyMinSpend: b.dailyMinSpend || null,
        adIds: Array.isArray(b.adIds) ? b.adIds.filter(Boolean) : [],
      };
      // ad_set_id stores the SOURCE ad set (the clone origin) for context.
      const launch = await db.createLaunch({ channel: "meta", adSetId: b.sourceAdSetId, package: pkg });
      await db.addEvent(launch.id, { actor: "system", action: "created" });
      return res.status(201).json({ launch, actuatorLive: meta.live() });
    }

    if (!b.name || !b.primaryText || !b.link) {
      return res.status(400).json({ error: "name, primaryText and link are required" });
    }
    const adSetId = b.adSetId || DEFAULT_AD_SET.id;
    if (!adSetId) return res.status(400).json({ error: NO_AD_SET });
    if (badMetaIds(res, { adSetId: String(adSetId) })) return;
    if (badKeys(res, { imageKey: b.imageKey, imageKeys: b.imageKeys })) return;
    const pkg = {
      channel: "meta",
      name: slugName(b.name),
      // Object-storage keys (durable; resolved to fresh presigned URLs at push
      // time) are the preferred path. imageUrl/images kept for legacy/external URLs.
      imageKey: b.imageKey || null,
      imageKeys: b.imageKeys || null, // { square, vertical, horizontal } storage keys → 3-size
      imageUrl: b.imageUrl || null,
      images: b.images || null, // { square, vertical, horizontal } URLs → 3-size path
      primaryText: b.primaryText,
      headline: b.headline || null,
      description: b.description || null,
      link: b.link,
      cta: b.cta || "LEARN_MORE",
      adSetId,
      adSetName: b.adSetName || (adSetId === DEFAULT_AD_SET.id ? DEFAULT_AD_SET.name : adSetId),
    };
    const launch = await db.createLaunch({ channel: "meta", adSetId, package: pkg });
    await db.addEvent(launch.id, { actor: "system", action: "created" });
    res.status(201).json({ launch, actuatorLive: meta.live() });
  } catch (err) {
    console.error("/api/launch failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Launches: list ---
app.get("/api/launches", async (req, res) => {
  try {
    res.json({ launches: await db.listLaunches(req.query.status), actuatorLive: meta.live() });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Launch detail + target (ad set / ad group) context for the approvals page ---
app.get("/api/launch/:id", async (req, res) => {
  try {
    const launch = await db.getLaunch(Number(req.params.id));
    if (!launch) return res.status(404).json({ error: "not found" });
    const target = await targetContext(launch.channel, launch.ad_set_id);
    // `target` is channel-generic; `adSet` kept as an alias for the existing Meta
    // approval card until the front-end reads `target`.
    res.json({ launch, target, adSet: target, actuatorLive: actuatorFor(launch.channel).live() });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Launch: edit copy / landing page (only while pending) ---
// The launch record is the authoritative source for what gets pushed. Editable
// fields differ by channel: Meta = primaryText/headline/description; Google RSA =
// headlines[]/descriptions[]/path1/path2. link + name are common.
//
// WRITE-BACK: when the launch came from a library creative, the same edit is saved
// onto that creative's `copy`. Without it the edit lived ONLY on this launch row, so
// the next push/retry of the creative resurrected the creative generator's original wording.
// The creative is the durable home for copy; a launch row is one attempt at pushing
// it. `meta.copyEditedAt` marks it as human-authored so the creative generator leaves it alone.
async function writeCopyBackToCreative(launch, patch) {
  const pkg = launch.package || {};
  if (!pkg.sourceCreativeId || launch.channel === "google") return null; // creatives are Meta-image today
  const copy = {};
  for (const k of ["primaryText", "headline", "description", "link", "cta"]) {
    if (k in patch) copy[k] = patch[k];
  }
  if (!Object.keys(copy).length) return null;
  try {
    const c = await db.getCreative(Number(pkg.sourceCreativeId));
    if (!c) return null;
    // Freeze the machine-written draft the FIRST time a person edits it. Without this the
    // write-back destroyed the original, so the /ad-copy learning loop only ever saw
    // finals and never what changed (sync-copy.js renders copyOriginal → copy diffs).
    const prevMeta = c.meta || {};
    const firstEdit = !prevMeta.copyEditedAt && !prevMeta.copyOriginal;
    const src = c.copy || {};
    const original = firstEdit
      ? { primaryText: src.primaryText ?? null, headline: src.headline ?? null, description: src.description ?? null, cta: src.cta ?? null, link: src.link ?? null }
      : null;
    // copy + meta are MERGE-patched JSONB, so only the edited keys change.
    const updated = await db.updateCreative(c.id, {
      copy,
      meta: {
        copyEditedAt: new Date().toISOString(),
        copyEditedFromLaunch: launch.id,
        ...(original ? { copyOriginal: original } : {}),
      },
    });
    return updated ? { id: updated.id, fields: Object.keys(copy) } : null;
  } catch (err) {
    // Never fail the launch edit because the library write-back failed — the launch
    // package (what actually pushes) is already saved at this point.
    console.error("copy write-back to creative failed:", err.message);
    return { id: Number(pkg.sourceCreativeId), error: err.message };
  }
}

app.patch("/api/launch/:id", async (req, res) => {
  try {
    const b = req.body || {};
    const patch = {};
    const launch = await db.getLaunch(Number(req.params.id));
    if (!launch) return res.status(404).json({ error: "not found" });
    const fields =
      launch.channel === "google"
        ? ["headlines", "descriptions", "link", "path1", "path2"]
        : ["primaryText", "headline", "description", "link", "cta"];
    for (const k of fields) if (k in b) patch[k] = b[k];
    if ("name" in b) patch.name = slugName(b.name);
    if (!Object.keys(patch).length) return res.status(400).json({ error: "no editable fields" });
    const updated = await db.patchPackage(Number(req.params.id), patch);
    if (!updated) return res.status(409).json({ error: "not editable (must be pending_approval)" });
    // Log the before as well as the after, so every edit is a reviewable diff.
    const before = {};
    for (const k of Object.keys(patch)) before[k] = (launch.package || {})[k] ?? null;
    await db.addEvent(updated.id, { actor: "web", action: "edited", detail: { ...patch, before } });
    const savedToCreative = await writeCopyBackToCreative(updated, patch);
    if (savedToCreative && !savedToCreative.error) {
      await db.addEvent(updated.id, { actor: "web", action: "copy_saved_to_creative", detail: savedToCreative });
    }
    res.json({ launch: updated, savedToCreative });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Launch: audit trail (who edited/approved/pushed what, when) --------------
// The events table already recorded every edit as a JSONB patch; there was no way to
// read it back. Needed to answer "what did I save on this launch, and when".
app.get("/api/launch/:id/events", async (req, res) => {
  try {
    const { rows } = await db.pool.query(
      `SELECT id, at, actor, action, detail FROM launch_events WHERE launch_id = $1 ORDER BY at ASC, id ASC`,
      [Number(req.params.id)]
    );
    res.json({ events: rows });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Clone: preview the exact tree WITHOUT writing (works even when armed
// live). The UI shows this before the reviewer approves. ?id=<launchId> ---
app.get("/api/launch/:id/preview", async (req, res) => {
  try {
    const launch = await db.getLaunch(Number(req.params.id));
    if (!launch) return res.status(404).json({ error: "not found" });
    const p = launch.package || {};
    const isMetaClone = launch.channel === "meta" && p.type === "clone_adset";
    const isGClone = launch.channel === "google" && (p.type === "clone_ad" || p.type === "clone_adgroup");
    if (!isMetaClone && !isGClone) {
      return res.status(400).json({ error: "preview is only for clone launches" });
    }
    // adSetId/adGroupId both alias the stored container so each actuator finds it.
    const pkg = { ...p, adSetId: launch.ad_set_id, adGroupId: launch.ad_set_id };
    let preview;
    if (isMetaClone) preview = await meta.duplicateAdSet(pkg, { forceDryRun: true });
    else if (p.type === "clone_ad") preview = await google.duplicateAd(pkg, { forceDryRun: true });
    else preview = await google.duplicateAdGroup(pkg, { forceDryRun: true });
    res.json({ preview });
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.meta || err.google || null });
  }
});

// --- Clone repair: copy the ads a partial clone left behind ------------------
// For a pushed clone_adset launch whose ad set exists but is missing ads. Only
// copies what isn't already there, so it's safe to re-run until the count matches.
app.post("/api/launch/:id/copy-missing-ads", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const launch = await db.getLaunch(id);
    if (!launch) return res.status(404).json({ error: "not found" });
    const p = launch.package || {};
    if (p.type !== "clone_adset") return res.status(400).json({ error: "only for clone_adset launches" });
    if (!launch.external_id) return res.status(409).json({ error: "no ad set was created for this launch yet" });
    // ?apiVersion=v20.0 pins the copy calls to an older Graph version — the escape
    // hatch for legacy creatives a newer version won't re-create (subcodes 3858504
    // / 2490085). Reads stay on the app's version.
    if (req.query.apiVersion && !/^v?\d{1,3}\.\d{1,2}$/.test(String(req.query.apiVersion))) {
      return res.status(400).json({ error: "apiVersion must look like v20.0" });
    }
    const result = await meta.copyMissingAds(p.adIds || [], launch.external_id, {
      version: req.query.apiVersion || undefined,
      limit: req.query.limit || undefined,
    });
    const failed = result.adErrors || [];
    if (!result.dryRun) {
      await db.updateLaunch(id, {
        status: "pushed",
        error: failed.length
          ? `partial: ${failed.length} ad(s) still failing — ${failed.map((f) => `${f.sourceAdId}: ${f.userTitle || f.error}`).join(" | ")}`
          : null,
      });
      await db.addEvent(id, { actor: "web", action: "copy_missing_ads", detail: result });
      if (result.rebuilt) {
        await db.addEvent(id, { actor: "web", action: "legacy_creatives_rebuilt", detail: { rebuilt: result.rebuilt } });
      }
    }
    res.json({ result });
  } catch (err) {
    console.error("/api/launch/:id/copy-missing-ads failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// --- Video launches: send the staged mp4s to Meta ahead of approval ------------
// Idempotent and safe to poll: sizes already on Meta are only re-checked. Once
// every video is processed, Meta renders a preview of the full creative — nothing
// is created, so that's the check the spec is valid before anyone approves it.
app.post("/api/launch/:id/prepare-video", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const launch = await db.getLaunch(id);
    if (!launch) return res.status(404).json({ error: "not found" });
    const p = launch.package || {};
    if (p.mediaType !== "video") return res.status(400).json({ error: "not a video launch" });
    if (launch.status !== "pending_approval") return res.status(409).json({ error: `launch is '${launch.status}'` });
    if (!meta.live()) return res.json({ dryRun: true, metaVideos: null });
    const metaVideos = await meta.prepareVideos(p);
    const ready = Object.values(metaVideos).every((v) => v.state === "ready");
    let check = null;
    if (ready) {
      const r = await meta.previewVideoAd({ ...p, metaVideos, adSetId: launch.ad_set_id });
      check = { ok: r.ok, error: r.error || null, at: new Date().toISOString() };
    }
    await db.patchPackage(id, { metaVideos, ...(check ? { videoCheck: check } : {}) });
    if (!p.metaVideos) await db.addEvent(id, { actor: "system", action: "videos_sent_to_meta", detail: { ids: Object.fromEntries(Object.entries(metaVideos).map(([k, v]) => [k, v.id])) } });
    if (check) await db.addEvent(id, { actor: "system", action: check.ok ? "video_check_passed" : "video_check_failed", detail: check });
    res.json({ metaVideos, ready, check });
  } catch (err) {
    console.error("/api/launch/:id/prepare-video failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// Meta's rendered preview of a video launch (iframe HTML). ?format=MOBILE_FEED_STANDARD|INSTAGRAM_REELS|…
app.get("/api/launch/:id/video-preview", async (req, res) => {
  try {
    const launch = await db.getLaunch(Number(req.params.id));
    if (!launch) return res.status(404).json({ error: "not found" });
    const fmt = /^[A-Z_]+$/.test(String(req.query.format || "")) ? req.query.format : undefined;
    res.json(await meta.previewVideoAd({ ...launch.package, adSetId: launch.ad_set_id }, fmt));
  } catch (err) {
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// --- Launches: approve (web) ---
app.post("/api/launch/:id/approve", async (req, res) => {
  const out = await approveLaunch(Number(req.params.id), "web");
  if (out.error) return res.status(out.code || 502).json({ error: out.error, detail: out.detail || null });
  res.json(out);
});

// --- Launches: reject ---
app.post("/api/launch/:id/reject", async (req, res) => {
  try {
    const launch = await db.getLaunch(Number(req.params.id));
    if (!launch) return res.status(404).json({ error: "not found" });
    const updated = await db.updateLaunch(launch.id, { status: "rejected" });
    await db.addEvent(launch.id, { actor: "web", action: "rejected" });
    res.json({ launch: updated });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Launches: retry a terminal launch ---------------------------------------
// A push fails for reasons that are transient (rate limit, flapping Graph call) or
// fixable outside the app (Meta's 50-ads-per-ad-set cap → delete dead ads first, an
// expired token → re-auth). Before this, a failed row was a dead end: the only
// action was Delete, and the creative it came from already read as 'pushed' so the
// library wouldn't offer another push either.
//
// Retry clones the package into a NEW pending_approval launch (retry_of → the
// original) so it goes through the same approve gate — nothing re-pushes silently.
// The original row stays in history as the record of the failure.
//
// Scope for a fan-out launch: default to only the ad sets that failed, so a
// partially-successful push doesn't duplicate the ads that did land. `scope:"all"`
// or an explicit adSets[] overrides.
function launchTargets(launch) {
  const p = launch.package || {};
  return Array.isArray(p.targets) && p.targets.length
    ? p.targets
    : [{ adSetId: launch.ad_set_id, adSetName: p.adSetName || null }];
}
function failedTargets(launch) {
  const results = Array.isArray((launch.package || {}).results) ? launch.package.results : [];
  return results
    .filter((r) => r.ok === false && r.adSetId)
    .map((r) => ({ adSetId: r.adSetId, adSetName: r.adSetName || null }));
}

app.post("/api/launch/:id/retry", async (req, res) => {
  try {
    const b = req.body || {};
    const id = Number(req.params.id);
    const launch = await db.getLaunch(id);
    if (!launch) return res.status(404).json({ error: "not found" });
    if (launch.status === "pending_approval" || launch.status === "pushing") {
      return res.status(409).json({ error: `launch is '${launch.status}' — nothing to retry yet` });
    }
    const p = launch.package || {};
    const failed = failedTargets(launch);
    // Clone launches are not idempotent: a clone that already created its ad set
    // would make a SECOND one on retry. Repair those with copy-missing-ads instead.
    if (/^clone_/.test(p.type || "")) {
      if (launch.external_id) {
        return res.status(409).json({
          error: p.type === "clone_adset"
            ? "this clone already created an ad set — use “Copy missing ads” to finish it instead of retrying (a retry would create a duplicate ad set)"
            : "this clone already created objects on the platform — retrying would duplicate them",
        });
      }
    } else if (launch.status === "pushed" && !failed.length) {
      return res.status(409).json({ error: "this launch pushed successfully — nothing failed to retry" });
    }
    // Which targets to re-push.
    let targets = null;
    if (Array.isArray(b.adSets) && b.adSets.length) {
      targets = b.adSets.filter((t) => t && (t.adSetId || t.id))
        .map((t) => ({ adSetId: t.adSetId || t.id, adSetName: t.adSetName || t.name || null }));
    } else if (b.scope === "all" || !failed.length) {
      targets = launchTargets(launch);
    } else {
      targets = failed;
    }
    if (!/^clone_/.test(p.type || "") && !targets.length) {
      return res.status(400).json({ error: "no targets to retry" });
    }
    // Refresh the IMAGE KEYS ONLY from the source creative. Creatives get re-rendered
    // in place (design fixes) and the superseded storage objects are deleted, so an
    // old launch package can point at keys that no longer exist.
    //
    // COPY IS NEVER REFRESHED HERE. The launch package is the authoritative record of
    // what gets pushed (see PATCH /api/launch/:id) — it carries any edits made on the
    // approval card, and re-reading the creative would silently throw them away and
    // resurrect the creative generator's original wording. Edits now flow the other way: saving
    // them on a launch writes them back to the creative.
    let refresh = null;
    if (p.sourceCreativeId) {
      const c = await db.getCreative(Number(p.sourceCreativeId));
      if (c) {
        const img = creativeImages(c);
        refresh = { imageKey: img.imageKey, imageKeys: img.imageKeys, ...(img.videoKeys ? { videoKeys: img.videoKeys } : {}) };
      }
    }
    const retry = await db.createRetry(id, {
      targets: /^clone_/.test(p.type || "") ? null : targets,
      patch: refresh,
    });
    if (!retry) return res.status(404).json({ error: "not found" });
    await db.addEvent(retry.id, {
      actor: "web",
      action: "created",
      detail: { retryOf: id, targets: targets.map((t) => t.adSetName || t.adSetId), previousError: launch.error || null },
    });
    await db.addEvent(id, { actor: "web", action: "retried", detail: { retryLaunchId: retry.id, targets: targets.length } });
    // Point the source creative at the retry so the library card tracks the attempt
    // that's actually in flight, and keep the push history on the creative.
    if (p.sourceCreativeId) {
      try {
        const c = await db.getCreative(Number(p.sourceCreativeId));
        if (c) {
          const history = Array.isArray((c.meta || {}).launches) ? c.meta.launches.slice(-19) : [];
          history.push({ launchId: retry.id, retryOf: id, at: new Date().toISOString(), adSets: targets.map((t) => t.adSetName || t.adSetId) });
          await db.updateCreative(c.id, { status: "pushed", launch_id: retry.id, meta: { launches: history } });
        }
      } catch (e) {
        console.error("retry: relinking creative failed:", e.message);
      }
    }
    res.status(201).json({ launch: retry, retryOf: id, targets, actuatorLive: actuatorFor(retry.channel).live() });
  } catch (err) {
    console.error("/api/launch/:id/retry failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Launches: delete (clear terminal test rows from approvals history) ---
app.delete("/api/launch/:id", async (req, res) => {
  try {
    const ok = await db.deleteLaunch(Number(req.params.id));
    if (!ok) return res.status(404).json({ error: "not found" });
    res.json({ deleted: Number(req.params.id) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Launched ads: the live-ad management table (both channels) ---
// Currently-live pushed ads, each enriched with its real platform status + a deep
// link. This backs the "Launched ads" section of the Approvals view.
app.get("/api/launched", async (_req, res) => {
  try {
    const launches = await db.listLaunched();
    const launched = await Promise.all(
      launches.map(async (l) => {
        const p = l.package || {};
        // Multi-target launch: one creative fanned out to N ad sets. external_id is a
        // comma-joined list; don't try to fetch a single live status for it.
        const multi = (p.targets && p.targets.length > 1) || (l.external_id || "").includes(",");
        if (multi) {
          const okTargets = (p.results || []).filter(r => r.ok && r.adId);
          // Fetch each fanned-out ad's real status so the row shows a truthful
          // aggregate (all live / all paused / mixed) instead of a blank.
          const perAd = await Promise.all(okTargets.map(async (t) => {
            try {
              const live = l.channel === "google" ? await google.adStatus(t.adId) : await meta.adStatus(t.adId);
              return {
                adSetName: t.adSetName || null, adId: t.adId,
                status: (live && live.status) || null,
                effectiveStatus: (live && live.effectiveStatus) || null,
                link: l.channel === "meta" ? meta.adsManagerLink(t.adId) : null,
              };
            } catch (e) {
              return { adSetName: t.adSetName || null, adId: t.adId, error: e.message };
            }
          }));
          const total = perAd.length || (l.external_id ? l.external_id.split(",").length : 0);
          const activeCount = perAd.filter(a => (a.status || "").toUpperCase() === "ACTIVE").length;
          const anyErr = perAd.some(a => a.error);
          const liveStatus = anyErr && !perAd.some(a => a.status) ? null
            : activeCount === 0 ? "PAUSED"
            : activeCount === total ? "ACTIVE"
            : "MIXED";
          const names = okTargets.map(t => t.adSetName).filter(Boolean);
          return {
            id: l.id, channel: l.channel, name: p.name || null,
            target: `${total} ad sets: ${names.join(", ")}`,
            externalId: l.external_id, parentId: l.parent_id || null,
            multi: true, adCount: total, activeCount, targets: perAd,
            liveStatus, liveError: liveStatus === null ? "could not read live status" : null,
            link: (perAd.find(a => a.link) || {}).link || null,
          };
        }
        let live = null;
        try {
          live = l.channel === "google" ? await google.adStatus(l.external_id) : await meta.adStatus(l.external_id);
        } catch (e) {
          live = { error: e.message };
        }
        return {
          id: l.id,
          channel: l.channel,
          name: p.name || null,
          target: p.adSetName || p.adGroupName || l.ad_set_id,
          externalId: l.external_id,
          parentId: l.parent_id || null,
          liveStatus: (live && live.status) || null,
          liveError: (live && live.error) || null,
          link: l.channel === "meta" ? meta.adsManagerLink(l.external_id) : null,
        };
      })
    );
    res.json({ launched, actuatorLive: meta.live() });
  } catch (err) {
    console.error("/api/launched failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Launched ad: pause / resume IN PLACE (immediate, low-risk, reversible) ---
// A creative fanned out to N ad sets is N live ads sharing one launch row. One
// click flips ALL of them: we fan out over every pushed ad (from the per-target
// results, or a comma-joined external_id) so a multi-target creative is managed
// as one unit. Partial failures are reported but never leave the call half-done
// silently — every attempt's outcome is returned.
async function setLaunchedStatus(id, status, res) {
  const launch = await db.getLaunch(id);
  if (!launch) return res.status(404).json({ error: "not found" });
  if (launch.status !== "pushed") {
    return res.status(409).json({ error: `launch is '${launch.status}', not a live pushed ad` });
  }
  const pkg = launch.package || {};
  // Prefer per-target results (they carry the ad-set/ad-group container per ad,
  // which Google needs). Fall back to the comma-joined external_id.
  let targets = (pkg.results || [])
    .filter((r) => r.ok && r.adId)
    .map((r) => ({ container: r.adSetId, adId: r.adId, adSetName: r.adSetName || null }));
  if (!targets.length) {
    const ids = String(launch.external_id || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!ids.length) return res.status(409).json({ error: "no external ad id on this launch" });
    targets = ids.map((adId) => ({ container: launch.ad_set_id, adId, adSetName: null }));
  }
  const results = [];
  for (const t of targets) {
    try {
      const r =
        launch.channel === "google"
          ? await google.setAdStatus(t.container || launch.ad_set_id, t.adId, status)
          : await meta.setAdStatus(t.adId, status);
      results.push({ adId: t.adId, adSetName: t.adSetName, ok: true, ...r });
    } catch (e) {
      results.push({ adId: t.adId, adSetName: t.adSetName, ok: false, error: e.message, apiError: e.meta || e.google || null });
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  const action = status === "ACTIVE" ? "resumed" : "paused";
  await db.addEvent(id, {
    actor: "web",
    action: okCount === 0 ? "status_failed" : action,
    detail: { requested: status, total: results.length, ok: okCount, results },
  });
  if (okCount === 0) {
    const first = results.find((r) => !r.ok) || {};
    return res.status(502).json({ error: first.error || "status change failed", detail: first.apiError || null, results });
  }
  res.json({
    ok: true,
    total: results.length,
    changed: okCount,
    partial: okCount < results.length,
    results,
  });
}
app.post("/api/launch/:id/pause", (req, res) => setLaunchedStatus(Number(req.params.id), "PAUSED", res));
app.post("/api/launch/:id/resume", (req, res) => setLaunchedStatus(Number(req.params.id), "ACTIVE", res));

// --- Launched ad: revise copy = versioned replace (goes through approve gate) ---
// Creates a NEW pending launch (v2) from the live ad's package + the edited copy,
// linked to the parent. Approving it pushes the new ad and pauses the old one.
app.post("/api/launch/:id/revise", async (req, res) => {
  try {
    const parent = await db.getLaunch(Number(req.params.id));
    if (!parent) return res.status(404).json({ error: "not found" });
    if (parent.status !== "pushed") {
      return res.status(409).json({ error: "can only revise a pushed (live) ad" });
    }
    const b = req.body || {};
    const fields =
      parent.channel === "google"
        ? ["headlines", "descriptions", "link", "path1", "path2"]
        : ["primaryText", "headline", "description", "link", "cta", "imageUrl", "images"];
    const patch = {};
    for (const k of fields) if (k in b) patch[k] = b[k];
    if ("name" in b) patch.name = slugName(b.name);
    if (!Object.keys(patch).length) return res.status(400).json({ error: "no edited fields" });
    const rev = await db.createRevision(parent.id, patch);
    if (!rev) return res.status(404).json({ error: "parent not found" });
    await db.addEvent(rev.id, { actor: "web", action: "created", detail: { revisionOf: parent.id, patch } });
    res.status(201).json({ launch: rev, revisionOf: parent.id, actuatorLive: meta.live() });
  } catch (err) {
    console.error("/api/launch/:id/revise failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// ===========================================================================
// PAUSE ENGINE (src/pauser.js) — the automatic retirement of underperforming ads.
//
// NOTE ON THE PAUSE PATH. /api/launch/:id/pause is keyed on a launches row and
// fans out over that launch's pushed ads. The engine cannot use it: it retires
// ads by META AD ID, most of which this app never launched. These routes go
// straight to meta.setAdStatus and keep their own audit trail (pause_runs /
// pause_decisions). Both paths end at the same Graph call, so a human pause and
// an engine pause are indistinguishable to Meta — as they should be.
// ===========================================================================

// Dry run. Guaranteed side-effect-free: the exact hit list the live sweep would
// act on, with every number each rule fired on. This is the calibration surface —
// change a threshold, re-hit this, see what moves.
app.get("/api/pauser/preview", async (_req, res) => {
  try {
    // actuatorLive is the OTHER lock. The UI needs both to say whether a sweep
    // could actually touch an ad, and PAUSER_LIVE alone is not enough.
    res.json({ ...(await pauser.preview()), actuatorLive: meta.live() });
  } catch (err) {
    console.error("/api/pauser/preview failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Manual sweep — same code path as the nightly cron, with the same locks. Still
// a no-op against Meta unless PAUSER_LIVE and ACTUATOR_LIVE are both true.
app.post("/api/pauser/run", async (req, res) => {
  const trigger = req.body && req.body.trigger ? String(req.body.trigger) : "manual";
  let runRow = null;
  try {
    const cfg = pauser.config();
    if (db.enabled()) {
      runRow = await db.startPauseRun({ trigger, mode: cfg.live ? "live" : "dry-run", config: cfg });
    }
    const result = await pauser.run({ actor: `web:${trigger}` });
    if (runRow) {
      await db.recordPauseDecisions(runRow.id, result.decisions);
      await db.finishPauseRun(runRow.id, {
        mode: result.mode, totals: result.totals, executed: result.executed,
        failed: result.failed, skipped: result.skipped, error: null,
      });
      return res.json({ ...result, runId: runRow.id });
    }
    res.json(result);
  } catch (err) {
    console.error("/api/pauser/run failed:", err.message);
    if (runRow) await db.finishPauseRun(runRow.id, { error: err.message }).catch(() => {});
    res.status(502).json({ error: err.message });
  }
});

// Run history + the decision log. `?runId=` scopes to one sweep, `?adId=` answers
// "why is this ad paused?" for a single ad.
app.get("/api/pauser/history", async (req, res) => {
  try {
    if (!db.enabled()) return res.json({ runs: [], decisions: [], dbEnabled: false });
    const [runs, decisions] = await Promise.all([
      db.listPauseRuns(30),
      db.listPauseDecisions({
        runId: req.query.runId ? Number(req.query.runId) : null,
        adId: req.query.adId ? String(req.query.adId) : null,
      }),
    ]);
    res.json({
      runs, decisions, dbEnabled: true,
      config: pauser.config(), actuatorLive: meta.live(),
    });
  } catch (err) {
    console.error("/api/pauser/history failed:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Undo. Resumes an engine-paused ad by ad id and stamps the decision resumed — a
// human overriding the engine is the highest-value recalibration signal there is,
// so it is recorded rather than silently reverted.
// Free slots under Meta's 50-ad cap by archiving PAUSED ads a person picked.
// Body: { adIds: [...] }. Never deletes; refuses ACTIVE ads (see archivePausedAd).
app.post("/api/meta/ads/archive", async (req, res) => {
  const adIds = Array.isArray((req.body || {}).adIds) ? req.body.adIds.map(String) : [];
  if (!adIds.length) return res.status(400).json({ error: "adIds[] is required" });
  if (badMetaIds(res, { adIds })) return;
  const results = [];
  for (const id of adIds) {
    try {
      results.push({ ok: true, ...(await meta.archivePausedAd(id)) });
    } catch (e) {
      results.push({ ok: false, adId: id, error: e.message });
    }
  }
  res.json({ archived: results.filter((r) => r.ok && !r.dryRun).length, results });
});

// Re-stamp a live ad's UTMs from the registry (new creative swapped onto the same ad).
app.post("/api/meta/ads/:adId/retag", async (req, res) => {
  if (badMetaIds(res, { adId: String(req.params.adId) })) return;
  try {
    res.json(await meta.retagAd(String(req.params.adId)));
  } catch (err) {
    console.error(`/api/meta/ads/${req.params.adId}/retag failed:`, err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// Only ads the engine itself paused (an executed, not-yet-resumed pause decision)
// can be resumed here; anything else is a plain status change for /api/launch/:id/resume
// or Ads Manager.
app.post("/api/pauser/resume/:adId", async (req, res) => {
  const adId = String(req.params.adId);
  if (badMetaIds(res, { adId })) return;
  if (!db.enabled()) return res.status(503).json({ error: "database not provisioned — no pause decisions to check" });
  try {
    const paused = await db.pausedAdIds();
    if (!paused.includes(adId)) {
      return res.status(409).json({ error: `ad ${adId} has no open pause decision from the pause engine — nothing to undo here` });
    }
    const r = await meta.setAdStatus(adId, "ACTIVE");
    const stamped = await db.markPauseResumed(adId, "web");
    res.json({ ok: true, adId, ...r, decisionsStamped: stamped });
  } catch (err) {
    console.error(`/api/pauser/resume/${adId} failed:`, err.message);
    res.status(502).json({ error: err.message, detail: err.meta || null });
  }
});

// --- Google Ads agent (Graphed google-ads plugin) ----------------------------
// The daily Testers → Winners agent runs as the `google-ads-daily` job
// (google-ads/jobs/google-ads-daily.ts). These routes are READ-ONLY views of it
// for the "Google Ads agent" page: warehouse KPIs, run sessions + traces, and
// the live setup checklist. The agent's TypeScript is loaded lazily through
// tsx's scoped tsImport, so the rest of this CommonJS server is untouched.
let _gadsDashboard;
function gadsDashboard() {
  if (!_gadsDashboard) {
    const { tsImport } = require("tsx/esm/api");
    _gadsDashboard = tsImport("../google-ads/core/google-ads/dashboard.ts", __filename).catch((err) => {
      _gadsDashboard = null;
      throw err;
    });
  }
  return _gadsDashboard;
}
const gadsSetup = require("./gads_setup");

app.get("/api/gads-agent/overview", async (_req, res) => {
  try {
    res.json(await (await gadsDashboard()).overviewData());
  } catch (err) {
    console.error("/api/gads-agent/overview failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/gads-agent/ad-tests", async (_req, res) => {
  try {
    res.json(await (await gadsDashboard()).adTestsData());
  } catch (err) {
    console.error("/api/gads-agent/ad-tests failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Overview of the two agent campaigns (google-ads/core/google-ads/program.ts):
// keywords per ad group, the search terms each matched + where they stand on the
// promote / negate bars, Winners, negatives, and the change timeline. Live Ads API.
let _gadsProgram;
function gadsProgram() {
  if (!_gadsProgram) {
    const { tsImport } = require("tsx/esm/api");
    _gadsProgram = tsImport("../google-ads/core/google-ads/program.ts", __filename).catch((err) => {
      _gadsProgram = null;
      throw err;
    });
  }
  return _gadsProgram;
}
app.get("/api/gads-agent/program", async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 90);
  const since = req.query.since ? String(req.query.since) : undefined;
  try {
    res.json(await (await gadsProgram()).programData({ days, since }));
  } catch (err) {
    console.error("/api/gads-agent/program failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/gads-agent/sessions", async (req, res) => {
  if (!db.enabled()) return res.json({ runs: [], selected: null, actions: [], error: "DATABASE_URL not set" });
  try {
    res.json(await (await gadsDashboard()).sessionsData(req.query.run ? String(req.query.run) : undefined));
  } catch (err) {
    console.error("/api/gads-agent/sessions failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Changes tab + daily Testers digest (google-ads/core/google-ads/changes.ts).
// The agent applies every Testers/Winners move itself except budget increases,
// which wait here for human approval; every applied change can be undone.
let _gadsChanges;
function gadsChanges() {
  if (!_gadsChanges) {
    const { tsImport } = require("tsx/esm/api");
    _gadsChanges = tsImport("../google-ads/core/google-ads/changes.ts", __filename).catch((err) => {
      _gadsChanges = null;
      throw err;
    });
  }
  return _gadsChanges;
}

app.get("/api/gads-agent/changes", async (req, res) => {
  if (!db.enabled()) return res.json({ changes: [], error: "DATABASE_URL not set" });
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 180);
  try {
    res.json(await (await gadsChanges()).listChanges(days));
  } catch (err) {
    console.error("/api/gads-agent/changes failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/gads-agent/digest", async (_req, res) => {
  if (!db.enabled()) return res.status(503).json({ error: "DATABASE_URL not set" });
  try {
    res.json(await (await gadsChanges()).digestData());
  } catch (err) {
    console.error("/api/gads-agent/digest failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

for (const [verb, fn] of [["undo", "undoChange"], ["approve", "approveChange"], ["reject", "rejectChange"]]) {
  app.post(`/api/gads-agent/changes/:id/${verb}`, async (req, res) => {
    try {
      const out = await (await gadsChanges())[fn](String(req.params.id));
      console.log(`[gads-agent] ${verb} ${req.params.id}: ${out.ok ? "ok" : out.error}`);
      res.status(out.ok ? 200 : out.status || 400).json(out);
    } catch (err) {
      console.error(`/api/gads-agent/changes/${req.params.id}/${verb} failed:`, err.message);
      res.status(502).json({ ok: false, error: err.message });
    }
  });
}

// One-time launch build (src/gads_bootstrap.js): plan | validate | apply.
// apply refuses unless both campaigns are PAUSED, and (409) unless both write
// locks are on: ACTUATOR_LIVE=true and writes.enabled in the client config.
const gadsBootstrap = require("./gads_bootstrap");
app.post("/api/gads-agent/bootstrap", async (req, res) => {
  const mode = ["plan", "validate", "apply"].includes(req.body?.mode) ? req.body.mode : "plan";
  if (mode === "apply") {
    const locked = gadsLocks.applyRefusal();
    if (locked) return res.status(409).json({ error: locked });
  }
  try {
    res.json(await gadsBootstrap.run(mode));
  } catch (err) {
    console.error("/api/gads-agent/bootstrap failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

// Post-launch Testers adjustments (src/gads_adjust.js): plan | validate | apply
// one change file from clients/google-ads/adjustments/. Testers, plus keyword
// adds in the campaigns listed in client.config.json adjust_other_campaigns.
const gadsAdjust = require("./gads_adjust");
app.post("/api/gads-agent/adjust", async (req, res) => {
  const mode = ["plan", "validate", "apply"].includes(req.body?.mode) ? req.body.mode : "plan";
  if (mode === "apply") {
    const locked = gadsLocks.applyRefusal();
    if (locked) return res.status(409).json({ error: locked });
  }
  try {
    res.json(await gadsAdjust.run(mode, req.body?.file));
  } catch (err) {
    console.error("/api/gads-agent/adjust failed:", err.message);
    res.status(502).json({ error: err.message, detail: err.google || null });
  }
});

app.get("/api/gads-agent/setup", async (_req, res) => {
  try {
    res.json(await gadsSetup.setupStatus());
  } catch (err) {
    console.error("/api/gads-agent/setup failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// --- DataForSEO research proxy ------------------------------------------------
// Keyword research for the google-ads agent is setup work done by a coding agent
// with the marketer, and DATAFORSEO_AUTH (the account's own DataForSEO login,
// optional) exists only in the cloud — so research calls go through here
// (Graphed-authenticated like every /api route). Allowlisted to read-only
// research endpoints; every call is billed to that DataForSEO account, so
// nothing here is called by the daily job or the dashboard.
const dataforseo = require("./dataforseo");
const DFS_ALLOWED = [
  /^dataforseo_labs\/google\/(keyword_ideas|keyword_suggestions|related_keywords|keywords_for_site|ranked_keywords|keyword_overview|search_intent|competitors_domain|domain_intersection|bulk_keyword_difficulty)\/live$/,
  /^keywords_data\/google_ads\/(keywords_for_site|keywords_for_keywords|search_volume)\/live$/,
  /^serp\/google\/organic\/live\/(regular|advanced)$/,
];
// Free account check (no credits): which login the secret belongs to + balance.
app.get("/api/research/dataforseo/account", async (_req, res) => {
  if (!dataforseo.configured()) return res.status(503).json({ error: "DATAFORSEO_AUTH not set on the web service" });
  try {
    const r = await fetch("https://api.dataforseo.com/v3/appendix/user_data", {
      headers: { Authorization: `Basic ${process.env.DATAFORSEO_AUTH}` },
    });
    const body = await r.json().catch(() => null);
    const u = body?.tasks?.[0]?.result?.[0] || {};
    res.status(r.ok ? 200 : 502).json({
      http: r.status,
      status: body?.status_code,
      message: body?.status_message,
      login: u.login || null,
      balance: u.money?.balance ?? null,
      total: u.money?.total ?? null,
      limits: u.money?.limits ? { day: u.money.limits.day } : null,
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/api/research/dataforseo", async (req, res) => {
  const { path: dfsPath, task } = req.body || {};
  if (!dataforseo.configured()) return res.status(503).json({ error: "DATAFORSEO_AUTH not set on the web service" });
  if (typeof dfsPath !== "string" || !DFS_ALLOWED.some((re) => re.test(dfsPath))) {
    return res.status(400).json({ error: "path not in the research allowlist", allowed: DFS_ALLOWED.map(String) });
  }
  try {
    const body = await dataforseo.call(dfsPath, task || {});
    res.json({ cost: body.cost, tasks: (body.tasks || []).map((t) => ({ cost: t.cost, result: t.result })) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ===========================================================================
// CORE-CAMPAIGN AUTOMATIONS (src/gcore.js) — alerts, weekly recommendations and
// negative-keyword proposals for the established Google campaigns. The daily job
// only records; the ONLY write is here, when a person approves a negative from the
// digest link (/gads-core.html?run=…&k=…&auto=1) or picks items on the page.
// ===========================================================================
const gcore = require("./gcore");
const gdb = require("./gcore_db");

// The one-click set: clear junk + competitor names. On-topic ("review") terms
// are never in it — they need a per-item click on the page.
const GCORE_ONE_CLICK = new Set(["junk", "competitor"]);

// Both locks for a core-campaign write (apply or undo): apply_enabled in
// core_automation.json AND ACTUATOR_LIVE=true. Null = allowed.
function gcoreWriteRefusal() {
  if (!gcore.config().apply_enabled) return "apply_enabled is false in core_automation.json — nothing sent to Google.";
  if (!google.live()) return "ACTUATOR_LIVE is not true — Google Ads writes are disarmed, nothing sent to Google.";
  return null;
}

async function gcoreApply(ids, actor) {
  const locked = gcoreWriteRefusal();
  if (locked) return { code: 409, error: locked };
  if (!google.configured()) return { code: 503, error: "Google Ads connector not configured on this service." };
  const claimed = await gdb.claimPending(ids);
  const results = [];
  for (const n of claimed) {
    try {
      const rn = await gcore.applyNegative(google, n);
      results.push(await gdb.setNegative(n.id, { status: "applied", resourceName: rn, by: actor }));
    } catch (e) {
      const msg = e.message || String(e);
      // Already present on the campaign (added by hand since the proposal) is the
      // outcome we wanted — record it as applied, without a resource to undo.
      if (/DUPLICATE|already exists/i.test(msg + JSON.stringify(e.google || ""))) {
        results.push(await gdb.setNegative(n.id, { status: "applied", error: "already on the campaign", by: actor }));
      } else {
        console.error(`[gcore] apply ${n.id} "${n.term}" failed:`, msg);
        results.push(await gdb.setNegative(n.id, { status: "failed", error: msg, by: actor }));
      }
    }
  }
  return { results, skipped: ids.length - claimed.length };
}

app.get("/api/gcore/latest", async (_req, res) => {
  if (!db.enabled()) return res.status(503).json({ error: "database not provisioned" });
  try {
    const run = await gdb.lastFinishedRun();
    if (!run) return res.json({ run: null });
    res.json({ run, negatives: await gdb.negativesForRun(run.id), config: { applyEnabled: !gcoreWriteRefusal(), applyLock: gcoreWriteRefusal() } });
  } catch (err) {
    console.error("/api/gcore/latest failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/gcore/run/:id", async (req, res) => {
  try {
    const run = await gdb.getRun(req.params.id);
    if (!run) return res.status(404).json({ error: "no such run" });
    res.json({ run, negatives: await gdb.negativesForRun(run.id), config: { applyEnabled: !gcoreWriteRefusal(), applyLock: gcoreWriteRefusal() } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/gcore/runs", async (_req, res) => {
  try { res.json({ runs: await gdb.listRuns(30) }); } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get("/api/gcore/negatives", async (_req, res) => {
  try { res.json({ pending: await gdb.pendingNegatives(), recent: await gdb.recentNegatives(200) }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// Body: { runId, key } → approve that run's one-click set (junk + competitor).
//       { ids: [..] }  → approve exactly these (any class; the page's checkboxes).
app.post("/api/gcore/approve", async (req, res) => {
  try {
    const { runId, key, ids } = req.body || {};
    let target = [];
    if (Array.isArray(ids) && ids.length) {
      target = ids.map(Number).filter(Number.isFinite);
    } else {
      const run = runId ? await gdb.getRun(runId) : null;
      if (!run || !key || key !== run.batch_key) return res.status(403).json({ error: "link key doesn't match this run" });
      target = (await gdb.negativesForRun(run.id)).filter((n) => n.status === "pending" && GCORE_ONE_CLICK.has(n.klass)).map((n) => Number(n.id));
    }
    if (!target.length) return res.json({ results: [], skipped: 0, note: "nothing pending to approve" });
    const out = await gcoreApply(target, "dashboard");
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json(out);
  } catch (err) {
    console.error("/api/gcore/approve failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Google validate-only dry run of pending negatives: proves the apply payload is
// accepted without changing the account or any row's status.
app.post("/api/gcore/validate", async (req, res) => {
  try {
    if (!google.configured()) return res.status(503).json({ error: "Google Ads connector not configured" });
    const rows = (await gdb.pendingNegatives()).filter((n) => !req.body?.runId || String(n.run_id) === String(req.body.runId));
    const results = [];
    for (const n of rows) {
      try { await gcore.applyNegative(google, n, { validateOnly: true }); results.push({ id: n.id, term: n.term, ok: true }); }
      catch (e) { results.push({ id: n.id, term: n.term, ok: false, error: e.message, google: e.google || null }); }
    }
    res.json({ checked: results.length, ok: results.filter((r) => r.ok).length, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/gcore/reject", async (req, res) => {
  try {
    const ids = ((req.body || {}).ids || []).map(Number).filter(Number.isFinite);
    const rows = await gdb.getNegatives(ids);
    const out = [];
    for (const n of rows) if (n.status === "pending") out.push(await gdb.setNegative(n.id, { status: "rejected", by: "dashboard" }));
    res.json({ results: out });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Undo removes the criterion from Google and marks the row `undone` (it stays
// suppressed, so the engine won't re-propose a term a person took back).
app.post("/api/gcore/undo/:id", async (req, res) => {
  try {
    const locked = gcoreWriteRefusal();
    if (locked) return res.status(409).json({ error: locked });
    const [n] = await gdb.getNegatives([Number(req.params.id)]);
    if (!n || n.status !== "applied") return res.status(409).json({ error: "only an applied negative can be undone" });
    if (!n.resource_name) return res.status(409).json({ error: "no Google resource recorded (it was already on the campaign) — remove it in Google Ads if needed" });
    if (!google.configured()) return res.status(503).json({ error: "Google Ads connector not configured on this service." });
    await gcore.removeNegative(google, n.resource_name);
    res.json({ result: await gdb.setNegative(n.id, { status: "undone", by: "dashboard" }) });
  } catch (err) {
    console.error(`/api/gcore/undo/${req.params.id} failed:`, err.message);
    res.status(502).json({ error: err.message });
  }
});

// Manual run (same code as the cron). Returns when the run is recorded.
app.post("/api/gcore/run", async (req, res) => {
  const { execFile } = require("child_process");
  const env = { ...process.env, GCORE_TRIGGER: "manual" };
  if ((req.body || {}).weekly) env.GCORE_WEEKLY = "true";
  execFile(process.execPath, [path.join(__dirname, "job_gcore.js")], { env, timeout: 600000 }, async (err, stdout, stderr) => {
    if (err) return res.status(500).json({ error: err.message, stderr: String(stderr).slice(-2000) });
    res.json({ ok: true, log: String(stdout).slice(-2000), run: await gdb.lastFinishedRun() });
  });
});

app.listen(PORT, "0.0.0.0", async () => {
  await conns.ensure().catch((e) => console.error("[connections] load failed:", e.message));
  console.log(`${BRAND.app_title || "AI Ad Manager"} listening on http://0.0.0.0:${PORT}`);
  console.log(`[actuator] ACTUATOR_LIVE=${process.env.ACTUATOR_LIVE === "true"} · db=${db.enabled()}`);
  const pc = pauser.config();
  console.log(
    `[pauser] PAUSER_LIVE=${pc.live} (armed=${pc.live && meta.live()}) · cap=${pc.activeCap}/ad set · ` +
      `peer-CTR<${pc.peerCtrRatio * 100}% · concept limit=$${pc.conceptSpendLimit} · ` +
      `max ${pc.maxPausesPerRun}/run · digest via /ad-pause`
  );
  try {
    const m = await meta.verify();
    console.log(m.ok
      ? `[meta] connected: ${m.account.name} (${m.account.id}, ${m.account.status}, ${m.account.currency})`
      : `[meta] not connected: ${m.error}`);
  } catch (err) {
    console.warn(`[meta] verify threw: ${err.message}`);
  }
  try {
    const g = await google.verify();
    console.log(g.ok
      ? `[google] connected: ${g.account.name} (${g.account.id}, ${g.account.status}, ${g.account.currency}) via ${g.apiVersion}`
      : `[google] not connected: ${g.error}`);
  } catch (err) {
    console.warn(`[google] verify threw: ${err.message}`);
  }
});
