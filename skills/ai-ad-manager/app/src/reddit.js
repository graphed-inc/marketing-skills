"use strict";

// Reddit Ads API connector (OAuth2 authorization-code flow).
//
// Reddit has no service-account route: a person (a business admin on the Reddit
// ad account) approves the developer app once in a browser, and Reddit
// hands back a permanent refresh token. Flow:
//   1. GET /api/reddit/connect   — PRIVATE (behind the Graphed gateway). Mints a
//      single-use `state`, then redirects to Reddit's consent screen.
//   2. GET /api/reddit/callback  — the ONLY public route on this service
//      (graphed.yaml `public.paths`), because Reddit's redirect lands without a
//      Graphed session. It does nothing unless `state` matches one minted in
//      step 1 within the last 15 minutes, so a stranger can't bind their own
//      Reddit account to the app.
//   3. The refresh token lives in Postgres (reddit_oauth), not a Graphed secret:
//      the app can't write secrets, and a secret change would need a redeploy.
//      Access tokens (~1h) are minted from it on demand and cached in the same row.
//      Both are encrypted at rest (AES-256-GCM, src/token_crypto.js) with the
//      secret TOKEN_KEY; without TOKEN_KEY the app refuses to store a token. A
//      plaintext row from before encryption is read once and re-saved encrypted.
//
// Secrets: REDDIT_CLIENT_ID + REDDIT_CLIENT_SECRET come from the approved app at
// reddit.com/prefs/apps (Ads API app). Env: REDDIT_REDIRECT_URI =
// https://<your service host>/api/reddit/callback (must match the app's
// registered Redirect URI), REDDIT_AD_ACCOUNT_ID = the a2_… ad account id.
// Tokens are only ever sent in headers.

const crypto = require("crypto");
const { pool } = require("./db");
const tokens = require("./token_crypto");

const AUTHORIZE_URL = "https://www.reddit.com/api/v1/authorize";
const TOKEN_URL = "https://www.reddit.com/api/v1/access_token";
const API = "https://ads-api.reddit.com/api/v3";
// Must match the app's registered Redirect URI byte-for-byte.
const REDIRECT_URI = (process.env.REDDIT_REDIRECT_URI || "").trim() || null;
const SCOPES = ["adsread", "adsedit", "adsconversions", "history", "read"];
const STATE_TTL_MIN = 15;
// Reddit throttles generic user agents hard; it asks for a unique, descriptive one.
const USER_AGENT = "web:ai-ad-manager:v0.1";

function adAccountId() {
  return (process.env.REDDIT_AD_ACCOUNT_ID || "").trim() || null;
}

function configured() {
  return Boolean(process.env.REDDIT_CLIENT_ID && process.env.REDDIT_CLIENT_SECRET && REDIRECT_URI);
}
const NOT_CONFIGURED = "REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET / REDDIT_REDIRECT_URI not set";

function basicAuth() {
  return "Basic " + Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_CLIENT_SECRET}`).toString("base64");
}

async function startAuthorization() {
  if (!tokens.keyConfigured()) throw new Error(tokens.NO_KEY);
  const state = crypto.randomBytes(24).toString("hex");
  await pool.query(`DELETE FROM reddit_oauth_states WHERE created_at < now() - interval '1 day'`);
  await pool.query(`INSERT INTO reddit_oauth_states (state) VALUES ($1)`, [state]);
  const q = new URLSearchParams({
    client_id: process.env.REDDIT_CLIENT_ID,
    response_type: "code",
    state,
    redirect_uri: REDIRECT_URI,
    duration: "permanent",
    scope: SCOPES.join(","),
  });
  return `${AUTHORIZE_URL}?${q}`;
}

// Single-use: the DELETE both checks and consumes the state.
async function consumeState(state) {
  if (!state) return false;
  const { rowCount } = await pool.query(
    `DELETE FROM reddit_oauth_states
      WHERE state = $1 AND created_at > now() - ($2 || ' minutes')::interval`,
    [state, String(STATE_TTL_MIN)]
  );
  return rowCount === 1;
}

async function tokenRequest(params) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: basicAuth(),
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": USER_AGENT,
    },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    throw new Error(`Reddit token exchange failed: ${body.error || res.status} ${body.message || ""}`.trim());
  }
  return body;
}

// Associated data for the two encrypted columns (see token_crypto.encrypt).
const AAD_REFRESH = "reddit_oauth.refresh_token";
const AAD_ACCESS = "reddit_oauth.access_token";

async function saveTokens(body, connectedBy) {
  if (!tokens.keyConfigured()) throw new Error(tokens.NO_KEY);
  const expiresAt = new Date(Date.now() + (Number(body.expires_in) || 3600) * 1000);
  await pool.query(
    `INSERT INTO reddit_oauth (id, refresh_token, access_token, expires_at, scope, connected_at, connected_by)
     VALUES (1, $1, $2, $3, $4, now(), $5)
     ON CONFLICT (id) DO UPDATE SET
       refresh_token = COALESCE(EXCLUDED.refresh_token, reddit_oauth.refresh_token),
       access_token  = EXCLUDED.access_token,
       expires_at    = EXCLUDED.expires_at,
       scope         = COALESCE(EXCLUDED.scope, reddit_oauth.scope),
       connected_at  = CASE WHEN EXCLUDED.refresh_token IS NOT NULL THEN now() ELSE reddit_oauth.connected_at END,
       connected_by  = COALESCE(EXCLUDED.connected_by, reddit_oauth.connected_by)`,
    [
      body.refresh_token ? tokens.encrypt(body.refresh_token, AAD_REFRESH) : null,
      body.access_token ? tokens.encrypt(body.access_token, AAD_ACCESS) : null,
      expiresAt,
      body.scope || null,
      connectedBy || null,
    ]
  );
}

async function handleCallback({ code, state, error }) {
  if (error) throw new Error(`Reddit returned: ${error}`);
  if (!(await consumeState(state))) {
    throw new Error("Invalid or expired state — start again from /api/reddit/connect.");
  }
  if (!code) throw new Error("Missing authorization code.");
  const body = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI });
  if (!body.refresh_token) {
    throw new Error("Reddit returned no refresh token (duration=permanent not honored?).");
  }
  await saveTokens(body, "oauth-callback");
  return { scope: body.scope };
}

async function accessToken() {
  const { rows } = await pool.query(`SELECT * FROM reddit_oauth WHERE id = 1`);
  const row = rows[0];
  if (!row) throw new Error("Reddit not connected — open /api/reddit/connect in the dashboard.");
  const refresh = tokens.decrypt(row.refresh_token, AAD_REFRESH);
  // Legacy plaintext row (stored before encryption): re-save it encrypted once.
  if (row.refresh_token && !tokens.isEncrypted(row.refresh_token)) {
    if (!tokens.keyConfigured()) throw new Error(tokens.NO_KEY);
    await pool.query(`UPDATE reddit_oauth SET refresh_token = $1, access_token = NULL WHERE id = 1`, [
      tokens.encrypt(refresh, AAD_REFRESH),
    ]);
  } else if (row.access_token && tokens.isEncrypted(row.access_token) && new Date(row.expires_at).getTime() - Date.now() > 60_000) {
    return tokens.decrypt(row.access_token, AAD_ACCESS);
  }
  const body = await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
  await saveTokens(body, null);
  return body.access_token;
}

async function api(method, path, payload) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      "User-Agent": USER_AGENT,
      ...(payload ? { "Content-Type": "application/json" } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Reddit Ads API ${method} ${path} → ${res.status}: ${JSON.stringify(body).slice(0, 400)}`);
    err.reddit = body;
    throw err;
  }
  return body;
}

// READ-ONLY connection check: who we are + the ad account we're scoped to.
async function verify() {
  if (!configured()) return { ok: false, error: NOT_CONFIGURED };
  try {
    const { rows } = await pool.query(`SELECT scope, connected_at FROM reddit_oauth WHERE id = 1`);
    if (!rows[0]) return { ok: false, error: "not connected — visit /api/reddit/connect", redirectUri: REDIRECT_URI };
    const me = await api("GET", "/me");
    if (!adAccountId()) return { ok: false, error: "REDDIT_AD_ACCOUNT_ID not set" };
    const account = await api("GET", `/ad_accounts/${adAccountId()}`);
    return { ok: true, scope: rows[0].scope, connectedAt: rows[0].connected_at, me: me.data, account: account.data };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  REDIRECT_URI,
  configured,
  adAccountId,
  startAuthorization,
  handleCallback,
  accessToken,
  api,
  verify,
};
