"use strict";

// Google Ads write actuator — the sibling of src/meta.js for the second channel.
// Mirrors the Meta actuator's seams exactly: read-only verify/list first, then a
// guarded write path (createAd) that only touches the account when
// ACTUATOR_LIVE === "true" and otherwise returns the exact payload it WOULD send.
//
// Transport: the Graphed Google Ads connection when one is set (Settings → Connections, or
// GOOGLE_ADS_CONNECTION_ID). Graphed holds the OAuth token and the developer token; every call is a Graphed
// Tools run (src/google_conn.js maps the REST shapes onto GOOGLE_ADS_SEARCH_GAQL / GOOGLE_ADS_BATCH_MUTATE).
//
// Without a connection it uses the Google Ads REST API via fetch with its own keys (no gRPC / no SDK
// dependency). Two auth modes are supported; whichever is configured wins (service-account is checked first):
//   1) SERVICE ACCOUNT (preferred) — sign a JWT with the SA private key and
//      exchange it for an access token. By default the SA authenticates as
//      itself (add its client_email as a user on the Ads account). With
//      GOOGLE_ADS_SA_DELEGATE=true it impersonates GOOGLE_ADS_IMPERSONATE_EMAIL
//      (the `sub` claim) via domain-wide delegation, which needs a Workspace
//      super-admin to authorize the SA client_id for the adwords scope.
//   2) OAUTH — exchange a long-lived refresh token for an access token.
// Either way, the API is then called with that access token + the developer token
// + (optional) manager login-customer-id.
//
// GAQL note: query text uses snake_case (customer.descriptive_name); the REST
// JSON response comes back camelCase (customer.descriptiveName). Ids in the URL /
// login-customer-id header must be digits only (no dashes).

const crypto = require("crypto");
const conns = require("./graphed_conn");
const googleConn = require("./google_conn");

// Google sunsets API versions roughly quarterly (~14 months of life each), so the
// version is env-overridable — bump it without a code change. Confirm
// the current stable version at developers.google.com/google-ads/api/docs/release-notes.
const API_VERSION = process.env.GOOGLE_ADS_API_VERSION || "v18";
const API = `https://googleads.googleapis.com/${API_VERSION}`;
const OAUTH = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/adwords";

// Single source of truth for the status a launched ad ships at, shared with the
// Meta actuator. The policy is currently ACTIVE-on-approve (dashboard approval is
// the single gate) — see meta.js LAUNCH_AD_STATUS. Importing it keeps both
// channels in lockstep so the paused-vs-active decision lives in exactly one place.
const { LAUNCH_AD_STATUS } = require("./meta");

// --- config ------------------------------------------------------------------
// Digits only — Google rejects dashed customer ids in the URL / header.
function digits(v) {
  return (v || "").toString().replace(/\D/g, "");
}
function customerId() {
  return digits(conns.current("google").account || process.env.GOOGLE_ADS_CUSTOMER_ID) || null;
}
function connectionId() {
  return conns.current("google").connectionId;
}
function loginCustomerId() {
  // The manager (MCC) account the operating account sits under. Optional — only
  // needed when the operating account is accessed through a manager.
  return digits(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID) || null;
}
// The service-account key, supplied as a secret. Prefer the base64 form
// (GOOGLE_ADS_SA_JSON_B64) — pasting raw multi-line JSON at a secret prompt is
// error-prone; base64 is one clean line. Falls back to raw JSON if that's set.
function serviceAccount() {
  let text = null;
  const b64 = process.env.GOOGLE_ADS_SA_JSON_B64;
  const raw = process.env.GOOGLE_ADS_SA_JSON;
  try {
    if (b64) text = Buffer.from(b64, "base64").toString("utf8");
    else if (raw) text = raw;
    if (!text) return null;
    const j = JSON.parse(text);
    return j.client_email && j.private_key ? j : null;
  } catch {
    return null;
  }
}

// Which auth mode is configured. Service account (preferred) is checked
// first; OAuth is the fallback. Returns null if neither is fully set.
function authMode() {
  if (serviceAccount()) return "service_account";
  if (
    process.env.GOOGLE_ADS_CLIENT_ID &&
    process.env.GOOGLE_ADS_CLIENT_SECRET &&
    process.env.GOOGLE_ADS_REFRESH_TOKEN
  ) {
    return "oauth";
  }
  return null;
}
// True when we should impersonate a Workspace user (domain-wide delegation)
// instead of authenticating AS the service account. Opt-in only — DWD needs a
// super-admin to authorize the SA client_id. Default is direct service-account auth.
function saDelegates() {
  return process.env.GOOGLE_ADS_SA_DELEGATE === "true" && Boolean(process.env.GOOGLE_ADS_IMPERSONATE_EMAIL);
}
// "connection" | "keys" | null. Sync: graphed_conn.ensure() keeps the stored choice at most a minute old.
function transport() {
  if (connectionId()) return "connection";
  if (process.env.GOOGLE_ADS_DEVELOPER_TOKEN && authMode()) return "keys";
  return null;
}
function configured() {
  return Boolean(transport() && customerId());
}
// Load the stored connection choice. Call before sync checks in a fresh process (jobs, the daily agent).
const ready = () => conns.ensure();

// One Google Ads REST call (path after customers/{id}/), on whichever transport is set. Returns the REST
// JSON shape either way. `customer` overrides the operating customer for this call.
async function post(path, body, { customer } = {}) {
  await conns.ensure();
  const cid = digits(customer) || customerId();
  if (connectionId()) return googleConn.post(path, body, connectionId(), { customerId: cid });
  const token = await accessToken();
  const res = await fetch(`${API}/customers/${cid}/${path}`, {
    method: "POST",
    headers: baseHeaders(token),
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw toError(json, res);
  return json;
}

// --- access token (cached) ---------------------------------------------------
// Acquire a short-lived access token via whichever auth mode is configured and
// cache it in-memory until ~60s before expiry so we don't round-trip every call.
let _token = { value: null, expiresAt: 0 };
async function accessToken() {
  const now = Date.now();
  if (_token.value && now < _token.expiresAt - 60_000) return _token.value;
  const mode = authMode();
  if (mode === "service_account") return tokenViaServiceAccount(now);
  if (mode === "oauth") return tokenViaOAuth(now);
  throw new Error(
    "Google Ads auth not configured (need a service-account key, or an OAuth client + refresh token)."
  );
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Sign a JWT (RS256) with the SA private key and exchange it for an access token.
// DEFAULT = authenticate AS the service account (2-legged):
// no `sub` claim, and the SA's client_email must be added as a USER on the Google
// Ads account. This needs NO Workspace domain-wide delegation. Setting
// GOOGLE_ADS_SA_DELEGATE=true (+ GOOGLE_ADS_IMPERSONATE_EMAIL) opts into the
// delegation path instead (adds `sub`), which requires a super-admin grant.
async function tokenViaServiceAccount(now) {
  const sa = serviceAccount();
  const tokenUri = sa.token_uri || OAUTH;
  const iat = Math.floor(now / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = { iss: sa.client_email, scope: SCOPE, aud: tokenUri, iat, exp: iat + 3600 };
  if (saDelegates()) claims.sub = process.env.GOOGLE_ADS_IMPERSONATE_EMAIL;
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  let signature;
  try {
    signature = crypto.createSign("RSA-SHA256").update(signingInput).sign(sa.private_key);
  } catch (e) {
    throw new Error(`could not sign JWT with the service-account private key: ${e.message}`);
  }
  const jwt = `${signingInput}.${b64url(signature)}`;
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }).toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    // Direct-SA: `unauthorized_client` at THIS step is rare — token minting for a
    // plain SA almost always succeeds; the SA-not-a-user problem shows up later as
    // a Google Ads PERMISSION_DENIED on the first API call. Delegation mode:
    // `unauthorized_client` means the client_id isn't authorized for the scope.
    const err = new Error(json.error_description || json.error || "service-account token exchange failed");
    err.google = json || null;
    throw err;
  }
  _token = { value: json.access_token, expiresAt: now + (Number(json.expires_in) || 3600) * 1000 };
  return _token.value;
}

// OAuth fallback: exchange a long-lived refresh token for an access token.
async function tokenViaOAuth(now) {
  const res = await fetch(OAUTH, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_ADS_CLIENT_ID,
      client_secret: process.env.GOOGLE_ADS_CLIENT_SECRET,
      refresh_token: process.env.GOOGLE_ADS_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }).toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error_description || json.error || "OAuth token exchange failed");
    err.google = json || null;
    throw err;
  }
  _token = { value: json.access_token, expiresAt: now + (Number(json.expires_in) || 3600) * 1000 };
  return _token.value;
}

function baseHeaders(token) {
  const h = {
    Authorization: `Bearer ${token}`,
    "developer-token": process.env.GOOGLE_ADS_DEVELOPER_TOKEN,
    "Content-Type": "application/json",
  };
  const mcc = loginCustomerId();
  if (mcc) h["login-customer-id"] = mcc;
  return h;
}

// Normalize a Google Ads REST error into the same shape the Meta client uses
// (err.message + err.google for the raw detail) so server.js can surface it.
function toError(json, res) {
  const g = Array.isArray(json?.error?.details) ? json.error.details : null;
  const first =
    g?.[0]?.errors?.[0]?.message ||
    json?.error?.message ||
    (res ? res.statusText : "Google Ads API error");
  const err = new Error(first);
  err.google = json?.error || json || null;
  return err;
}

// GAQL search (read). Returns the flat results array (camelCase objects). Follows
// nextPageToken so callers get the full set for the small reads we run.
// NOTE: googleAds:search no longer accepts `pageSize` (v24 fixes it at 10,000 and
// rejects the field with PAGE_SIZE_NOT_SUPPORTED), so we never send it.
async function search(gaql) {
  const results = [];
  let pageToken;
  do {
    const json = await post("googleAds:search", { query: gaql, ...(pageToken ? { pageToken } : {}) });
    for (const r of json.results || []) results.push(r);
    pageToken = json.nextPageToken;
  } while (pageToken);
  return results;
}

// Mutate (write). endpoint e.g. "adGroupAds". validateOnly=true asks Google to
// check the operation without creating anything (used for the /validate preflight).
async function mutate(endpoint, operations, { validateOnly = false } = {}) {
  return post(`${endpoint}:mutate`, { operations, partialFailure: false, validateOnly });
}

// --- read-only ---------------------------------------------------------------
// Credential + reachability check, matching meta.verify()'s contract (never
// throws; captures errors in the result).
async function verify() {
  await conns.ensure();
  if (!configured()) {
    const error = transport()
      ? "Google Ads is connected, but no customer account is picked yet (Settings → Connections)."
      : "Google Ads is not connected (Settings → Connections).";
    return { ok: false, configured: false, error };
  }
  try {
    const rows = await search(
      `SELECT customer.id, customer.descriptive_name, customer.currency_code,
              customer.time_zone, customer.status, customer.manager
       FROM customer LIMIT 1`,
      1
    );
    const c = rows[0]?.customer || {};
    return {
      ok: true,
      configured: true,
      apiVersion: API_VERSION,
      transport: transport(),
      authMode: connectionId() ? "graphed_connection" : authMode(),
      account: {
        id: c.id || customerId(),
        name: c.descriptiveName || null,
        status: c.status || null,
        currency: c.currencyCode || null,
        timezone: c.timeZone || null,
        manager: Boolean(c.manager),
      },
    };
  } catch (err) {
    return { ok: false, configured: true, error: err.message, detail: err.google || null };
  }
}

// Diagnostic: which customer accounts can this identity (the SA) actually see?
// listAccessibleCustomers takes NO login-customer-id and NO customer in the path,
// so it isolates "does the SA have access at all" from "is the login/customer
// pairing right". Returns the resource names, e.g. ["customers/1234567890", …].
async function listAccessibleCustomers() {
  await conns.ensure();
  if (connectionId()) return (await conns.accounts("google")).map((a) => a.id);
  const token = await accessToken();
  const res = await fetch(`${API}/customers:listAccessibleCustomers`, {
    method: "GET",
    // Deliberately NO login-customer-id header here.
    headers: { Authorization: `Bearer ${token}`, "developer-token": process.env.GOOGLE_ADS_DEVELOPER_TOKEN },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw toError(json, res);
  return (json.resourceNames || []).map((r) => r.replace("customers/", ""));
}

// Diagnostic: the full account tree the SA can reach, with names + manager flags,
// so we can pick the right CUSTOMER_ID (the account running the campaigns) and
// LOGIN_CUSTOMER_ID (its manager). For each directly-accessible account, ask for
// its customer_client list (self + descendants). Names are not secrets.
async function customerTree() {
  const roots = await listAccessibleCustomers();
  const viaConnection = Boolean(connectionId());
  const token = viaConnection ? null : await accessToken();
  const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  const query =
    "SELECT customer_client.id, customer_client.descriptive_name, customer_client.manager, " +
    "customer_client.level, customer_client.status FROM customer_client";
  const out = [];
  for (const cid of roots) {
    try {
      if (viaConnection) {
        const json = await post("googleAds:search", { query }, { customer: cid });
        out.push({ root: cid, clients: (json.results || []).map((r) => ({
          id: r.customerClient?.id, name: r.customerClient?.descriptiveName, manager: r.customerClient?.manager,
          level: r.customerClient?.level, status: r.customerClient?.status,
        })) });
        continue;
      }
      const res = await fetch(`${API}/customers/${cid}/googleAds:search`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "developer-token": devToken,
          "login-customer-id": cid,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query:
            "SELECT customer_client.id, customer_client.descriptive_name, customer_client.manager, " +
            "customer_client.level, customer_client.status FROM customer_client",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        out.push({ root: cid, error: json?.error?.message || res.statusText });
        continue;
      }
      out.push({
        root: cid,
        clients: (json.results || []).map((r) => ({
          id: r.customerClient?.id,
          name: r.customerClient?.descriptiveName,
          manager: r.customerClient?.manager,
          level: r.customerClient?.level,
          status: r.customerClient?.status,
        })),
      });
    } catch (e) {
      out.push({ root: cid, error: e.message });
    }
  }
  return out;
}

// List ad groups so a launch can target an existing one (inheriting its
// targeting + budget). Responsive Search Ads live in SEARCH campaigns — surface
// the channel type so the UI can steer toward SEARCH ad groups for the MVP.
async function listAdGroups(campaignId) {
  const filter = campaignId ? ` AND campaign.id = ${digits(campaignId)}` : "";
  const rows = await search(
    `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.type,
            campaign.id, campaign.name, campaign.advertising_channel_type, campaign.status
     FROM ad_group
     WHERE ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED'${filter}
     ORDER BY campaign.name
     LIMIT 500`
  );
  return rows.map((r) => ({
    id: r.adGroup?.id,
    name: r.adGroup?.name,
    status: r.adGroup?.status,
    type: r.adGroup?.type || null,
    campaign: r.campaign
      ? {
          id: r.campaign.id,
          name: r.campaign.name,
          channelType: r.campaign.advertisingChannelType,
          status: r.campaign.status,
        }
      : null,
  }));
}

// PMax asset groups + their assets (READ-ONLY, SELECT only). Returns each asset
// group's metrics for [from, to] and every non-removed asset with Google's own
// performance_label (BEST / GOOD / LOW / LEARNING / PENDING) and field_type.
// Used to see which assets drag a PMax asset group down before a refresh.
async function listPmaxAssets(campaignId, from, to) {
  const cid = digits(campaignId);
  if (!cid) throw new Error("campaignId is required");
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!iso.test(from || "") || !iso.test(to || "")) throw new Error("from and to must be YYYY-MM-DD");
  const groups = await search(
    `SELECT asset_group.id, asset_group.name, asset_group.status, asset_group.ad_strength,
            metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions,
            metrics.conversions_value
     FROM asset_group
     WHERE campaign.id = ${cid} AND asset_group.status != 'REMOVED'
       AND segments.date BETWEEN '${from}' AND '${to}'`
  );
  const assets = await search(
    `SELECT asset_group.id, asset_group.name, asset_group_asset.field_type,
            asset_group_asset.performance_label, asset_group_asset.status,
            asset.id, asset.name, asset.type, asset.text_asset.text,
            asset.image_asset.full_size.url, asset.image_asset.full_size.width_pixels,
            asset.image_asset.full_size.height_pixels,
            asset.youtube_video_asset.youtube_video_id, asset.youtube_video_asset.youtube_video_title
     FROM asset_group_asset
     WHERE campaign.id = ${cid} AND asset_group_asset.status != 'REMOVED'
     LIMIT 2000`
  );
  return { groups, assets };
}

// List campaigns for the clone pickers: choosing a source to browse, and (for an
// ad-group clone) choosing the destination campaign. Surfaces the channel type so
// the UI can gate destinations to SEARCH (RSAs + keyword ad groups only live
// there) and the bidding strategy so we know whether an ad-group cpc_bid is even
// allowed on the destination (see duplicateAdGroup).
async function listCampaigns() {
  const rows = await search(
    `SELECT campaign.id, campaign.name, campaign.status,
            campaign.advertising_channel_type, campaign.bidding_strategy_type
     FROM campaign
     WHERE campaign.status != 'REMOVED'
     ORDER BY campaign.name
     LIMIT 500`
  );
  return rows.map((r) => ({
    id: r.campaign?.id,
    name: r.campaign?.name,
    status: r.campaign?.status,
    channelType: r.campaign?.advertisingChannelType,
    biddingStrategy: r.campaign?.biddingStrategyType,
  }));
}

// Read the full creative of every ad in an ad group — the source material for a
// clone. Google has NO copy endpoint, so we read the RSA assets here and re-create
// them via createAd/buildAdOperation. Only RESPONSIVE_SEARCH_AD can be rebuilt
// (that's all buildAdOperation represents); other ad types are surfaced with
// clonable:false so the UI can disable + explain them rather than silently drop.
async function listAdsInAdGroup(adGroupId) {
  const rows = await search(
    `SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type,
            ad_group_ad.status, ad_group_ad.ad.final_urls, ad_group_ad.ad.final_url_suffix,
            ad_group_ad.ad.responsive_search_ad.headlines,
            ad_group_ad.ad.responsive_search_ad.descriptions,
            ad_group_ad.ad.responsive_search_ad.path1,
            ad_group_ad.ad.responsive_search_ad.path2
     FROM ad_group_ad
     WHERE ad_group.id = ${digits(adGroupId)} AND ad_group_ad.status != 'REMOVED'
     LIMIT 200`
  );
  return rows.map((r) => {
    const ad = r.adGroupAd?.ad || {};
    const rsa = ad.responsiveSearchAd || {};
    const type = ad.type || null;
    return {
      id: ad.id,
      name: ad.name || null,
      type,
      status: r.adGroupAd?.status || null,
      link: (ad.finalUrls && ad.finalUrls[0]) || null,
      finalUrlSuffix: ad.finalUrlSuffix || null,
      headlines: (rsa.headlines || []).map((h) => h.text).filter(Boolean),
      descriptions: (rsa.descriptions || []).map((d) => d.text).filter(Boolean),
      path1: rsa.path1 || null,
      path2: rsa.path2 || null,
      clonable: type === "RESPONSIVE_SEARCH_AD",
    };
  });
}

// Read an ad group's keyword criteria so a clone can bring them along. Positive
// and negative keywords are both criteria on the ad group; the `negative` flag is
// preserved. Match type (EXACT|PHRASE|BROAD) carries over as-is.
async function listKeywords(adGroupId) {
  const rows = await search(
    `SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text,
            ad_group_criterion.keyword.match_type, ad_group_criterion.negative,
            ad_group_criterion.status
     FROM ad_group_criterion
     WHERE ad_group.id = ${digits(adGroupId)}
       AND ad_group_criterion.type = 'KEYWORD'
       AND ad_group_criterion.status != 'REMOVED'
     LIMIT 500`
  );
  return rows.map((r) => {
    const c = r.adGroupCriterion || {};
    return {
      text: c.keyword?.text || null,
      matchType: c.keyword?.matchType || null,
      negative: Boolean(c.negative),
      status: c.status || null,
    };
  }).filter((k) => k.text);
}

// Ad-group + campaign context for the approvals view (the Google analogue of
// meta.adSetContext). Graceful on error/block.
async function adGroupContext(adGroupId) {
  try {
    // NOTE: campaign_budget is NOT selectable FROM ad_group (Google rejects it as
    // an incompatible resource). Read ad-group + campaign here, then fetch the
    // budget in a second query FROM campaign (where campaign_budget IS joinable).
    const rows = await search(
      `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.type,
              ad_group.cpc_bid_micros,
              campaign.id, campaign.name, campaign.advertising_channel_type,
              campaign.status, campaign.bidding_strategy_type, campaign.final_url_suffix
       FROM ad_group WHERE ad_group.id = ${digits(adGroupId)} LIMIT 1`
    );
    const r = rows[0];
    if (!r) return { error: "ad group not found" };
    const micros = (v) => (v != null ? Number(v) / 1e6 : null);
    // Second query: the campaign's daily budget (optional — don't fail on it).
    let dailyBudget = null;
    const campId = r.campaign?.id;
    if (campId) {
      try {
        const b = await search(
          `SELECT campaign_budget.amount_micros FROM campaign WHERE campaign.id = ${digits(campId)} LIMIT 1`
        );
        dailyBudget = micros(b[0]?.campaignBudget?.amountMicros);
      } catch {
        /* budget is a nice-to-have; leave null if it can't be read */
      }
    }
    return {
      name: r.adGroup?.name || null,
      status: r.adGroup?.status || null,
      type: r.adGroup?.type || null,
      cpcBid: micros(r.adGroup?.cpcBidMicros),
      dailyBudget,
      budgetLevel: "campaign",
      campaign: r.campaign
        ? {
            id: r.campaign.id,
            name: r.campaign.name,
            channelType: r.campaign.advertisingChannelType,
            status: r.campaign.status,
            biddingStrategy: r.campaign.biddingStrategyType,
          }
        : null,
      finalUrlSuffix: r.campaign?.finalUrlSuffix || null,
    };
  } catch (e) {
    return { error: e.message };
  }
}

// --- writes ------------------------------------------------------------------
function live() {
  return process.env.ACTUATOR_LIVE === "true";
}

// --- UTM (final_url_suffix) --------------------------------------------------
// Google carries UTMs on the ad's final_url_suffix (key=value&key=value, no
// leading "?"), keeping finalUrls a clean landing page. Values are
// lowercase-hyphenated. RULE (mirrors the Meta pattern): for an
// ad dropped into an EXISTING ad group, INHERIT the utm_source/medium/campaign
// the sibling ads (or the campaign) already use and only swap in utm_content.
// Google conventions: utm_term holds
// the competitor keyword on competitor campaigns; GCLID auto-captured by tagging.
function slug(s) {
  return String(s || "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
}
function isCleanUtm(v) {
  return typeof v === "string" && v.length > 0 && /^[a-z0-9._-]+$/.test(v);
}
// Parse a final_url_suffix ("utm_source=google-ads&utm_medium=paid-search&…").
function parseSuffix(raw) {
  const out = {};
  if (!raw) return out;
  for (const pair of String(raw).replace(/^\?/, "").split("&")) {
    const i = pair.indexOf("=");
    if (i < 0) continue;
    try { out[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1)); } catch { /* ignore */ }
  }
  return out;
}
function buildSuffix({ source, medium, campaign, content }) {
  return `utm_source=${source}&utm_medium=${medium}&utm_campaign=${campaign}&utm_content=${content}`;
}
// Inherit source/medium/campaign from a clean sibling ad (or the campaign's own
// final_url_suffix), swapping in this ad's content. House default:
// google-ads / paid-search / <campaign-name slug>.
async function inheritedSuffix(adGroupId, adName, campaignName) {
  const content = slug(adName);
  const fallback = () =>
    buildSuffix({ source: "google-ads", medium: "paid-search", campaign: slug(campaignName || ""), content });
  let candidates = [];
  try {
    const rows = await search(
      `SELECT ad_group_ad.ad.final_url_suffix
       FROM ad_group_ad
       WHERE ad_group.id = ${digits(adGroupId)} AND ad_group_ad.status != 'REMOVED'
       LIMIT 50`,
      50
    );
    candidates = rows.map((r) => r.adGroupAd?.ad?.finalUrlSuffix).filter(Boolean);
  } catch {
    return { suffix: fallback(), inherited: false };
  }
  const tally = new Map();
  for (const raw of candidates) {
    const u = parseSuffix(raw);
    if (!isCleanUtm(u.utm_source) || !isCleanUtm(u.utm_medium) || !isCleanUtm(u.utm_campaign)) continue;
    const key = JSON.stringify({ source: u.utm_source, medium: u.utm_medium, campaign: u.utm_campaign });
    tally.set(key, (tally.get(key) || 0) + 1);
  }
  if (!tally.size) return { suffix: fallback(), inherited: false };
  const ranked = [...tally.entries()].sort((a, b) => b[1] - a[1]);
  return { suffix: buildSuffix({ ...JSON.parse(ranked[0][0]), content }), inherited: true };
}

async function campaignNameForAdGroup(adGroupId) {
  try {
    const rows = await search(
      `SELECT campaign.name FROM ad_group WHERE ad_group.id = ${digits(adGroupId)} LIMIT 1`,
      1
    );
    return rows[0]?.campaign?.name || null;
  } catch {
    return null;
  }
}

// --- RSA assembly ------------------------------------------------------------
// RSA limits: 3–15 headlines (≤30 chars each), 2–4 descriptions (≤90 chars each),
// path1/path2 ≤15 chars. We DON'T silently truncate copy (that would change its
// meaning) — over-limit assets are a hard error so the copy is fixed upstream.
const RSA = { HEAD_MIN: 3, HEAD_MAX: 15, HEAD_LEN: 30, DESC_MIN: 2, DESC_MAX: 4, DESC_LEN: 90, PATH_LEN: 15 };

// Pinning: a headline/description string may end in a pin tag — "Acme CRM
// Software [H1]" pins it to HEADLINE_1 (H1–H3; D1–D2 for descriptions).
// Tags live inside the plain text so they survive the approvals editor (one
// line per asset), PATCH edits, and TSV intake; the tag is stripped before the
// 30/90-char limits are checked and never reaches Google as text. An object
// {text, pinnedField} is accepted too. Use it when the brand name + core category
// must sit in positions 1–2 of every RSA.
const PIN_TAG = /\s*\[(H[1-3]|D[1-2])\]\s*$/i;
function pinnedAsset(raw, kind) {
  if (raw && typeof raw === "object") {
    const text = String(raw.text || "").trim();
    return raw.pinnedField ? { text, pinnedField: raw.pinnedField } : { text };
  }
  const str = String(raw || "");
  const m = str.match(PIN_TAG);
  if (!m) return { text: str.trim() };
  const tag = m[1].toUpperCase();
  const field = `${tag[0] === "H" ? "HEADLINE" : "DESCRIPTION"}_${tag[1]}`;
  const text = str.replace(PIN_TAG, "").trim();
  // A headline tagged [D1] (or vice versa) is a typo — keep the text, drop the pin.
  const matchesKind = (kind === "headline") === (tag[0] === "H");
  return matchesKind ? { text, pinnedField: field } : { text };
}

function normalizeAssets(pkg) {
  const heads = (pkg.headlines || []).map((h) => pinnedAsset(h, "headline")).filter((h) => h.text);
  const descs = (pkg.descriptions || []).map((d) => pinnedAsset(d, "description")).filter((d) => d.text);
  const errors = [];
  if (heads.length < RSA.HEAD_MIN) errors.push(`need ≥${RSA.HEAD_MIN} headlines, got ${heads.length}`);
  if (descs.length < RSA.DESC_MIN) errors.push(`need ≥${RSA.DESC_MIN} descriptions, got ${descs.length}`);
  const overH = heads.filter((h) => h.text.length > RSA.HEAD_LEN);
  const overD = descs.filter((d) => d.text.length > RSA.DESC_LEN);
  if (overH.length) errors.push(`headline(s) over ${RSA.HEAD_LEN} chars: ${overH.map((h) => `"${h.text}" (${h.text.length})`).join(", ")}`);
  if (overD.length) errors.push(`description(s) over ${RSA.DESC_LEN} chars: ${overD.map((d) => `"${d.text}" (${d.text.length})`).join(", ")}`);
  // Google allows at most 3 headlines pinned to one position and 2 descriptions.
  const pinCount = {};
  for (const a of [...heads, ...descs]) if (a.pinnedField) pinCount[a.pinnedField] = (pinCount[a.pinnedField] || 0) + 1;
  for (const [field, n] of Object.entries(pinCount)) {
    const max = field.startsWith("HEADLINE") ? 3 : 2;
    if (n > max) errors.push(`${n} assets pinned to ${field} (max ${max})`);
  }
  // Trim to Google's maximums (excess assets are fine to drop; deficits errored above).
  return {
    headlines: heads.slice(0, RSA.HEAD_MAX),
    descriptions: descs.slice(0, RSA.DESC_MAX),
    errors,
  };
}

// Build the adGroupAd create operation from a launch package + resolved context.
function buildAdOperation(pkg, ctx, assets) {
  const rsa = {
    headlines: assets.headlines.map((h) => (h.pinnedField ? { text: h.text, pinnedField: h.pinnedField } : { text: h.text })),
    descriptions: assets.descriptions.map((d) => (d.pinnedField ? { text: d.text, pinnedField: d.pinnedField } : { text: d.text })),
  };
  const p1 = (pkg.path1 || "").trim().slice(0, RSA.PATH_LEN);
  const p2 = (pkg.path2 || "").trim().slice(0, RSA.PATH_LEN);
  if (p1) rsa.path1 = p1;
  if (p1 && p2) rsa.path2 = p2; // path2 is only valid alongside path1
  const ad = {
    finalUrls: [pkg.link],
    responsiveSearchAd: rsa,
  };
  if (ctx.finalUrlSuffix) ad.finalUrlSuffix = ctx.finalUrlSuffix;
  return {
    create: {
      adGroup: `customers/${customerId()}/adGroups/${digits(pkg.adGroupId)}`,
      // ctx.status: PAUSED when the launch requests it (pkg.paused — e.g. a first
      // live test you want to eyeball before it serves), else the shared
      // LAUNCH_AD_STATUS default (currently ACTIVE-on-approve).
      status: ctx.status || statusFor({}),
      ad,
    },
  };
}

// A launch can opt into landing PAUSED regardless of the ACTIVE default — set at
// stage/intake time (pkg.paused). Safe for first tests; never auto-spends.
// Google's AdGroupAdStatus enum is ENABLED/PAUSED — Meta's "ACTIVE" (the shared
// LAUNCH_AD_STATUS value) is rejected with INVALID_ARGUMENT (validate-only
// catches it). Map any non-paused default to ENABLED here, once.
function statusFor(pkg) {
  if (pkg.paused) return "PAUSED";
  return String(LAUNCH_AD_STATUS).toUpperCase() === "PAUSED" ? "PAUSED" : "ENABLED";
}

// Create a Responsive Search Ad in an existing ad group, shipped at
// LAUNCH_AD_STATUS. Returns { dryRun, adId, resourceName, payloads, appliedRules }
// — the same contract shape server.js expects from meta.createAd (adId feeds
// external_id).
async function createAd(pkg) {
  if (!pkg.adGroupId) throw new Error("adGroupId is required (target an existing Google ad group).");
  const isLive = live();

  const assets = normalizeAssets(pkg);
  if (assets.errors.length) {
    throw new Error(`RSA copy invalid: ${assets.errors.join("; ")}`);
  }

  const campaignName = await campaignNameForAdGroup(pkg.adGroupId);
  const utm = await inheritedSuffix(pkg.adGroupId, pkg.name, campaignName);
  const ctx = { finalUrlSuffix: utm.suffix, status: statusFor(pkg) };

  const operation = buildAdOperation(pkg, ctx, assets);

  const appliedRules = {
    headlines: `${assets.headlines.length} (of ${RSA.HEAD_MAX} max)`,
    descriptions: `${assets.descriptions.length} (of ${RSA.DESC_MAX} max)`,
    finalUrl: pkg.link,
    finalUrlSuffix: `${utm.suffix}${utm.inherited ? " (inherited from ad group)" : " (house default — no clean sibling found)"}`,
    status: `${ctx.status}${pkg.paused ? " (per-launch pause override)" : ""}`,
  };

  if (!isLive) {
    return { dryRun: true, payloads: { operation }, appliedRules };
  }

  const out = await mutate("adGroupAds", [operation]);
  const resourceName = out.results?.[0]?.resourceName || null;
  // resourceName: customers/{cid}/adGroupAds/{adGroupId}~{adId}
  const adId = resourceName ? resourceName.split("~").pop() : null;
  return { dryRun: false, adId, resourceName, payloads: { operation }, appliedRules };
}

// Preflight: server-side validate the exact operation WITHOUT creating it
// (Google's validateOnly). The Google analogue of /api/meta/placements — verify a
// push will be accepted before spending an approval. Requires live credentials
// (validateOnly still authenticates + validates against the real account).
async function validateAd(pkg) {
  if (!pkg.adGroupId) throw new Error("adGroupId is required.");
  const assets = normalizeAssets(pkg);
  if (assets.errors.length) return { ok: false, stage: "local", errors: assets.errors };
  const campaignName = await campaignNameForAdGroup(pkg.adGroupId);
  const utm = await inheritedSuffix(pkg.adGroupId, pkg.name, campaignName);
  const operation = buildAdOperation(pkg, { finalUrlSuffix: utm.suffix, status: statusFor(pkg) }, assets);
  try {
    await mutate("adGroupAds", [operation], { validateOnly: true });
    return { ok: true, stage: "google", operation };
  } catch (err) {
    return { ok: false, stage: "google", error: err.message, detail: err.google || null, operation };
  }
}

// Non-secret diagnostic: which auth pieces resolve, WITHOUT leaking any value.
// Lengths/booleans only — enough to pinpoint a bad secret (e.g. a base64 key that
// didn't paste) without exposing credentials.
function diagnose() {
  const sa = serviceAccount();
  const cid = customerId();
  return {
    apiVersion: API_VERSION,
    transport: transport(),
    authMode: authMode(),
    configured: configured(),
    // "direct" = authenticate as the SA (its email must be an Ads-account user);
    // "delegated" = impersonate a Workspace user (needs domain-wide delegation).
    saAuthStyle: saDelegates() ? "delegated" : "direct",
    // The SA identity — this is the email to add as a user on the Ads account for
    // the direct path. Not a secret (it's a public identifier).
    saClientEmail: sa ? sa.client_email : null,
    hasDeveloperToken: Boolean(process.env.GOOGLE_ADS_DEVELOPER_TOKEN),
    customerIdDigits: cid ? cid.length : 0,
    loginCustomerIdDigits: loginCustomerId() ? loginCustomerId().length : 0,
    saJsonEnvPresent: Boolean(process.env.GOOGLE_ADS_SA_JSON_B64 || process.env.GOOGLE_ADS_SA_JSON),
    saJsonB64Length: (process.env.GOOGLE_ADS_SA_JSON_B64 || "").length,
    saParsedOk: Boolean(sa),
    saHasClientEmail: Boolean(sa && sa.client_email),
    saHasPrivateKey: Boolean(sa && sa.private_key),
  };
}

// --- Manage a launched ad -----------------------------------------------------
// In-place status change. Google ad status is mutable via adGroupAds:mutate with
// an update mask (the RSA text is NOT — that's why copy edits are a replace).
// The ad_group_ad resource is reconstructed from the ad group + ad id we stored.
async function setAdStatus(adGroupId, adId, status) {
  const u = String(status).toUpperCase();
  const s = u === "ENABLED" || u === "ACTIVE" ? "ENABLED" : "PAUSED";
  const resourceName = `customers/${customerId()}/adGroupAds/${digits(adGroupId)}~${digits(adId)}`;
  if (!live()) return { dryRun: true, adId, wouldSet: s };
  await mutate("adGroupAds", [{ updateMask: "status", update: { resourceName, status: s } }]);
  return { dryRun: false, adId, status: s };
}

// Live status of a launched ad (for the "Launched ads" table).
async function adStatus(adId) {
  try {
    const rows = await search(
      `SELECT ad_group_ad.status, ad_group_ad.ad.id FROM ad_group_ad WHERE ad_group_ad.ad.id = ${digits(adId)} LIMIT 1`
    );
    const r = rows[0];
    if (!r) return { id: adId, error: "ad not found" };
    // Normalize Google's ENABLED → ACTIVE so the UI can treat both channels alike.
    const raw = r.adGroupAd?.status || null;
    return { id: adId, status: raw === "ENABLED" ? "ACTIVE" : raw };
  } catch (e) {
    return { id: adId, error: e.message };
  }
}

// --- clone writers -----------------------------------------------------------
// Google has NO copy/clone endpoint (unlike Meta's /{id}/copies). Every clone is
// read-the-source (listAdsInAdGroup / listKeywords / adGroupContext) then
// re-create via mutate ADD. These are the ADD builders the orchestrators drive.

// Create a new ad group in a campaign. Lands PAUSED.
async function createAdGroup({ campaignId, name, type, cpcBidMicros }) {
  const create = {
    campaign: `customers/${customerId()}/campaigns/${digits(campaignId)}`,
    name,
    status: "PAUSED",
  };
  if (type) create.type = type;
  if (cpcBidMicros != null) create.cpcBidMicros = String(cpcBidMicros);
  const out = await mutate("adGroups", [{ create }]);
  const resourceName = out.results?.[0]?.resourceName || null;
  const id = resourceName ? resourceName.split("/").pop() : null;
  return { id, resourceName };
}

// Recreate keyword criteria on the new ad group (positive + negative), one batched
// mutate. Match type + negative flag preserved. Positive keywords ship ENABLED
// (they can't serve while the ad group + ads are PAUSED, so PAUSED-ing them too
// would just be extra clicks at activation); negatives carry no status.
async function createKeywords(adGroupId, keywords) {
  const ops = (keywords || [])
    .filter((k) => k && k.text)
    .map((k) => {
      const create = {
        adGroup: `customers/${customerId()}/adGroups/${digits(adGroupId)}`,
        negative: Boolean(k.negative),
        keyword: { text: k.text, matchType: k.matchType || "BROAD" },
      };
      if (!k.negative) create.status = "ENABLED";
      return { create };
    });
  if (!ops.length) return { created: 0, resourceNames: [] };
  const out = await mutate("adGroupCriteria", ops);
  const resourceNames = (out.results || []).map((r) => r.resourceName).filter(Boolean);
  return { created: resourceNames.length, resourceNames };
}

// --- clone orchestrators -----------------------------------------------------
// Mirror meta.duplicateAdSet's contract: { dryRun, adId, payloads, appliedRules }
// so server.js + the /preview endpoint reuse the Meta plumbing unchanged. adId
// feeds external_id. forceDryRun lets the UI preview the exact tree with ZERO
// writes even when armed live. Clones ALWAYS land PAUSED.

// Clone ONE Responsive Search Ad into an existing (destination) ad group.
async function duplicateAd(pkg, opts = {}) {
  const isLive = live() && !opts.forceDryRun;
  const src = pkg.sourceAdGroupId;
  const dest = pkg.destinationAdGroupId;
  const srcAdId = pkg.sourceAdId;
  if (!src) throw new Error("clone_ad needs a sourceAdGroupId");
  if (!dest) throw new Error("clone_ad needs a destinationAdGroupId");
  if (!srcAdId) throw new Error("clone_ad needs a sourceAdId");

  const ads = await listAdsInAdGroup(src);
  const source = ads.find((a) => String(a.id) === String(srcAdId));
  if (!source) throw new Error(`source ad ${srcAdId} not found in ad group ${src}`);
  if (!source.clonable) throw new Error(`ad ${srcAdId} is ${source.type || "a non-RSA ad"} — only RESPONSIVE_SEARCH_AD ads can be cloned`);
  if (!source.link) throw new Error("source ad has no final URL to clone");

  const name = pkg.newName || source.name || "cloned-ad";
  const adPkg = {
    adGroupId: dest,
    name,
    headlines: source.headlines,
    descriptions: source.descriptions,
    link: source.link,
    path1: source.path1,
    path2: source.path2,
  };
  const assets = normalizeAssets(adPkg);
  if (assets.errors.length) throw new Error(`source RSA can't be re-created: ${assets.errors.join("; ")}`);

  const destCampaignName = pkg.destinationCampaignName || (await campaignNameForAdGroup(dest));
  const utm = await inheritedSuffix(dest, name, destCampaignName);
  const operation = buildAdOperation(adPkg, { finalUrlSuffix: utm.suffix, status: "PAUSED" }, assets);

  const appliedRules = {
    action: "Clone one RSA into an existing ad group",
    sourceAd: `${source.name || source.id} (from ad group ${pkg.sourceAdGroupName || src})`,
    destinationAdGroup: pkg.destinationAdGroupName || dest,
    destinationCampaign: destCampaignName || "—",
    headlines: `${assets.headlines.length} (of ${RSA.HEAD_MAX} max)`,
    descriptions: `${assets.descriptions.length} (of ${RSA.DESC_MAX} max)`,
    finalUrl: source.link,
    finalUrlSuffix: `${utm.suffix}${utm.inherited ? " (inherited from destination ad group)" : " (house default — no clean sibling found)"}`,
    status: "PAUSED (always, for review)",
  };

  if (!isLive) return { dryRun: true, payloads: { createAd: operation }, appliedRules };
  const out = await mutate("adGroupAds", [operation]);
  const resourceName = out.results?.[0]?.resourceName || null;
  const adId = resourceName ? resourceName.split("~").pop() : null;
  return { dryRun: false, adId, resourceName, payloads: { createAd: operation }, appliedRules };
}

// Clone an ad group — its RSAs and (by default) its keywords — into a destination
// SEARCH campaign. New ad group + ads land PAUSED; partial-failure tolerant.
async function duplicateAdGroup(pkg, opts = {}) {
  const isLive = live() && !opts.forceDryRun;
  const src = pkg.sourceAdGroupId;
  const destCampaignId = pkg.destinationCampaignId;
  if (!src) throw new Error("clone_adgroup needs a sourceAdGroupId");
  if (!destCampaignId) throw new Error("clone_adgroup needs a destinationCampaignId");
  if (!pkg.newName) throw new Error("clone_adgroup needs a newName");

  const ctx = await adGroupContext(src);
  if (ctx.error) throw new Error(`can't read source ad group: ${ctx.error}`);
  const campaigns = await listCampaigns();
  const destCampaign = campaigns.find((c) => String(c.id) === String(destCampaignId));
  if (!destCampaign) throw new Error(`destination campaign ${destCampaignId} not found`);
  // Google nuance: RSAs + keyword ad groups only exist in SEARCH campaigns. Block
  // a non-SEARCH destination up front (PMax uses asset groups, not ad groups).
  if (destCampaign.channelType !== "SEARCH") {
    throw new Error(`destination campaign "${destCampaign.name}" is ${destCampaign.channelType}, not SEARCH — ad groups with RSAs/keywords can only be cloned into a SEARCH campaign`);
  }

  const allAds = await listAdsInAdGroup(src);
  const clonable = allAds.filter((a) => a.clonable && a.link);
  const wanted = Array.isArray(pkg.adIds) && pkg.adIds.length
    ? clonable.filter((a) => pkg.adIds.map(String).includes(String(a.id)))
    : clonable;
  const skipped = allAds.filter((a) => !a.clonable).map((a) => ({ id: a.id, name: a.name, type: a.type }));
  const keywords = pkg.includeKeywords === false ? [] : await listKeywords(src);

  // Ad-group cpc_bid is only valid when the destination campaign uses manual CPC.
  const carryBid = destCampaign.biddingStrategy === "MANUAL_CPC" && ctx.cpcBid != null;
  const cpcBidMicros = carryBid ? Math.round(ctx.cpcBid * 1e6) : null;
  const agType = ctx.type || "SEARCH_STANDARD";
  const posKw = keywords.filter((k) => !k.negative).length;
  const negKw = keywords.filter((k) => k.negative).length;

  const appliedRules = {
    action: "Clone an ad group (ads + keywords) into a SEARCH campaign",
    sourceAdGroup: ctx.name || src,
    destinationCampaign: `${destCampaign.name} (SEARCH)`,
    newAdGroupName: pkg.newName,
    adGroupType: agType,
    cpcBid: carryBid ? `$${ctx.cpcBid} (manual CPC campaign)` : "inherit campaign bidding (no ad-group bid)",
    adsToCopy: `${wanted.length} RSA${wanted.length === 1 ? "" : "s"}`,
    adsSkipped: skipped.length ? `${skipped.length} non-RSA skipped: ${skipped.map((s) => s.type).join(", ")}` : "none",
    keywords: keywords.length ? `${posKw} positive + ${negKw} negative` : (pkg.includeKeywords === false ? "not copied (toggle off)" : "none found on source"),
    status: "ad group + ads land PAUSED (always, for review)",
  };
  const plannedAds = wanted.map((a) => ({ name: a.name || a.id, headlines: a.headlines.length, descriptions: a.descriptions.length }));

  if (!isLive) {
    return {
      dryRun: true,
      appliedRules,
      plan: {
        newAdGroup: { name: pkg.newName, type: agType, cpcBid: carryBid ? ctx.cpcBid : null, campaign: destCampaign.name },
        ads: plannedAds,
        keywords: keywords.map((k) => ({ text: k.text, matchType: k.matchType, negative: k.negative })),
        skipped,
      },
      payloads: {
        createAdGroup: {
          campaign: `customers/${customerId()}/campaigns/${digits(destCampaignId)}`,
          name: pkg.newName, type: agType, status: "PAUSED",
          ...(cpcBidMicros != null ? { cpcBidMicros: String(cpcBidMicros) } : {}),
        },
        ads: plannedAds,
        keywords: keywords.length,
      },
    };
  }

  // Live: create the ad group, then fan out its ads + keywords.
  const ag = await createAdGroup({ campaignId: destCampaignId, name: pkg.newName, type: agType, cpcBidMicros });
  const newAdGroupId = ag.id;
  const createdAdIds = [];
  const adErrors = [];
  for (const a of wanted) {
    try {
      const adPkg = { adGroupId: newAdGroupId, name: a.name || pkg.newName, headlines: a.headlines, descriptions: a.descriptions, link: a.link, path1: a.path1, path2: a.path2 };
      const assets = normalizeAssets(adPkg);
      if (assets.errors.length) throw new Error(assets.errors.join("; "));
      const utm = await inheritedSuffix(newAdGroupId, adPkg.name, destCampaign.name);
      const op = buildAdOperation(adPkg, { finalUrlSuffix: utm.suffix, status: "PAUSED" }, assets);
      const out = await mutate("adGroupAds", [op]);
      const rn = out.results?.[0]?.resourceName || null;
      createdAdIds.push(rn ? rn.split("~").pop() : null);
    } catch (e) {
      adErrors.push({ ad: a.name || a.id, error: e.message });
    }
  }
  let createdKeywordCount = 0;
  if (keywords.length) {
    try {
      const kw = await createKeywords(newAdGroupId, keywords);
      createdKeywordCount = kw.created;
    } catch (e) {
      adErrors.push({ keywords: true, error: e.message });
    }
  }
  return {
    dryRun: false,
    adId: newAdGroupId, // → external_id
    newAdGroupId,
    createdAdIds: createdAdIds.filter(Boolean),
    createdKeywordCount,
    adErrors: adErrors.length ? adErrors : undefined,
    appliedRules,
    payloads: { newAdGroupId, ads: createdAdIds.filter(Boolean), keywords: createdKeywordCount },
  };
}

// Every YouTube video attached to a PMax asset group or a Demand Gen ad, with the
// video's title and YouTube id — the inventory a "which videos are missing from
// Google" audit needs. READ-ONLY. Removed links are excluded.
async function listVideoAssets() {
  const pmax = await search(
    `SELECT campaign.id, campaign.name, campaign.status, asset_group.id, asset_group.name,
            asset_group.status, asset_group_asset.status, asset_group_asset.field_type,
            asset.id, asset.name, asset.youtube_video_asset.youtube_video_id,
            asset.youtube_video_asset.youtube_video_title
     FROM asset_group_asset
     WHERE asset.type = 'YOUTUBE_VIDEO' AND asset_group_asset.status != 'REMOVED'`
  );
  const dg = await search(
    `SELECT campaign.id, campaign.name, campaign.status, ad_group.id, ad_group.name,
            ad_group.status, ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.name,
            ad_group_ad.ad.type,
            ad_group_ad.ad.demand_gen_video_responsive_ad.videos,
            ad_group_ad.ad.video_responsive_ad.videos
     FROM ad_group_ad
     WHERE campaign.advertising_channel_type IN ('DEMAND_GEN', 'VIDEO')
       AND ad_group_ad.status != 'REMOVED'`
  );
  const ids = new Set();
  for (const r of dg) {
    const ad = r.adGroupAd?.ad || {};
    for (const v of [...(ad.demandGenVideoResponsiveAd?.videos || []), ...(ad.videoResponsiveAd?.videos || [])]) {
      if (v.asset) ids.add(v.asset);
    }
  }
  const assetInfo = {};
  if (ids.size) {
    const list = [...ids].map((a) => `'${a}'`).join(",");
    const rows = await search(
      `SELECT asset.resource_name, asset.id, asset.name,
              asset.youtube_video_asset.youtube_video_id, asset.youtube_video_asset.youtube_video_title
       FROM asset WHERE asset.resource_name IN (${list})`
    );
    for (const r of rows) assetInfo[r.asset.resourceName] = r.asset;
  }
  const vid = (a) => ({
    assetId: a?.id || null,
    assetName: a?.name || null,
    youtubeId: a?.youtubeVideoAsset?.youtubeVideoId || null,
    youtubeTitle: a?.youtubeVideoAsset?.youtubeVideoTitle || null,
  });
  return {
    pmax: pmax.map((r) => ({
      campaign: r.campaign?.name, campaignStatus: r.campaign?.status,
      assetGroup: r.assetGroup?.name, assetGroupStatus: r.assetGroup?.status,
      linkStatus: r.assetGroupAsset?.status, ...vid(r.asset),
    })),
    demandGen: dg.flatMap((r) => {
      const ad = r.adGroupAd?.ad || {};
      const vids = [...(ad.demandGenVideoResponsiveAd?.videos || []), ...(ad.videoResponsiveAd?.videos || [])];
      return vids.map((v) => ({
        campaign: r.campaign?.name, campaignStatus: r.campaign?.status,
        adGroup: r.adGroup?.name, adGroupStatus: r.adGroup?.status,
        ad: ad.name || ad.id, adType: ad.type, adStatus: r.adGroupAd?.status,
        ...vid(assetInfo[v.asset]),
      }));
    }),
  };
}

module.exports = {
  transport,
  connectionId,
  ready,
  post, // one REST call on the active transport (googleAds:search | googleAds:mutate | <resource>:mutate)
  listVideoAssets,
  verify,
  diagnose,
  listAccessibleCustomers,
  customerTree,
  configured,
  customerId,
  listAdGroups,
  listCampaigns,
  listPmaxAssets,
  listAdsInAdGroup,
  listKeywords,
  adGroupContext,
  createAd,
  createAdGroup,
  createKeywords,
  duplicateAd,
  duplicateAdGroup,
  validateAd,
  setAdStatus,
  adStatus,
  live,
  apiVersion: API_VERSION,
  // Shared with the google-ads daily agent (google-ads/core/google-ads/client.ts)
  // so both paths authenticate the same way (SA + DWD + developer token).
  accessToken,
  baseHeaders,
  toError,
  mutate, // used by src/gcore.js to apply/undo approved negatives
  search, // read-only GAQL — used by the google-ads agent setup checklist (src/gads_setup.js)
};
