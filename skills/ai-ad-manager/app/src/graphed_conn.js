"use strict";

// Graphed connections for the ad platforms. The user signs in to Meta Ads and Google Ads once on graphed.com
// (the Connect buttons in Settings → Connections); this app keeps only the connection id and which ad account /
// customer to act on. No OAuth tokens live here: every call runs as a Graphed Tools run with `connection`, so
// Graphed holds the credentials and refreshes them.
//
// Reads that power the dashboards still come from the warehouse. This module carries the live calls: listing
// ad sets and audiences for a clone, pausing, copying, Google Ads mutations.
//
// Precedence per provider: a connection picked in the app (ad_connections table), then the env vars
// META_CONNECTION_ID / GOOGLE_ADS_CONNECTION_ID. With neither, meta.js and google.js fall back to their own
// keys (META_ACCESS_TOKEN, GOOGLE_ADS_*), as before.

const { Pool } = require("pg");

const PROVIDERS = {
  meta: { toolkit: "metaads", label: "Meta Ads", env: "META_CONNECTION_ID", accountEnv: "META_AD_ACCOUNT_ID" },
  google: { toolkit: "googleads", label: "Google Ads", env: "GOOGLE_ADS_CONNECTION_ID", accountEnv: "GOOGLE_ADS_CUSTOMER_ID" },
};
const NAME_PREFIX = "AI Ad Manager · ";
const WAIT_SECONDS = 5 * 60;
const CACHE_MS = 60_000;

let pool = null;
const db = () => (pool ||= process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, allowExitOnIdle: true }) : null);

// --- SDK -------------------------------------------------------------------------------------------------
let graphedP = null;
async function graphed() {
  if (!graphedP) {
    graphedP = import("@graphed-inc/sdk").then(({ Graphed }) => {
      const g = new Graphed();
      if (!g.isConfigured()) throw new Error("GRAPHED_TOKEN missing — Graphed connections work in the hosted service or `graphed dev run`");
      return g;
    });
    graphedP.catch(() => { graphedP = null; });
  }
  return graphedP;
}

// Tests swap in fakes. Never set in production.
let fake = null;
function setFake(f) { fake = f; cache = { at: 0, rows: {} }; }

// Run one connection tool and return its data. Connection tools answer { data, error, successful }.
async function run(toolId, input, connectionId, { idempotencyKey } = {}) {
  if (fake?.tool) return unwrap(toolId, await fake.tool(toolId, input, connectionId));
  const g = await graphed();
  const started = await g.tools.start(toolId, input, { connection: connectionId, ...(idempotencyKey ? { idempotencyKey } : {}) });
  const done = await g.tools.wait(started.id, { timeoutSeconds: WAIT_SECONDS, pollMs: 1000 });
  if (done.status !== "ready") {
    const err = new Error(providerMessage(done.statusMessage) || `${toolId} ${done.status}`);
    err.status = 502;
    err.provider = parseJson(done.statusMessage);
    throw err;
  }
  return unwrap(toolId, await g.tools.downloadResult(started.id, { timeoutMs: 2 * 60_000 }));
}
function unwrap(toolId, r) {
  if (r && r.successful === false) {
    const err = new Error(`${toolId}: ${providerMessage(r.error) || "failed"}`);
    err.status = 502;
    err.provider = parseJson(r.error);
    throw err;
  }
  const d = r && Object.prototype.hasOwnProperty.call(r, "data") ? r.data : r;
  return d && d.response_data !== undefined ? d.response_data : d;
}
function parseJson(s) { try { return typeof s === "string" ? JSON.parse(s) : s || null; } catch { return null; } }
// Prefer the platform's human message (Meta error_user_msg, Google error details) over the raw JSON.
function providerMessage(s) {
  const j = parseJson(s);
  const e = j?.error || j;
  if (e && typeof e === "object") return e.error_user_msg || e.message || JSON.stringify(e).slice(0, 400);
  return s ? String(s).slice(0, 400) : "";
}

// --- Stored choice ----------------------------------------------------------------------------------------
// One row per provider: which Graphed connection, and which ad account (Meta act_…) / customer (Google, digits).
let cache = { at: 0, rows: {} };
async function ensure({ force = false } = {}) {
  if (!force && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const rows = {};
  if (fake?.rows) Object.assign(rows, fake.rows);
  else if (db()) {
    try {
      const r = await db().query(`SELECT * FROM ad_connections`);
      for (const row of r.rows) rows[row.provider] = row;
    } catch (e) {
      if (!/ad_connections/.test(e.message)) console.error("[connections] load failed:", e.message);
    }
  }
  cache = { at: Date.now(), rows };
  return rows;
}
// Sync view for code that cannot await (accountId(), customerId(), configured()). ensure() runs at startup,
// at the top of every job, and before every live call, so this is at most a minute old.
function current(provider) {
  const p = PROVIDERS[provider];
  const row = cache.rows[provider] || {};
  const connId = row.status === "active" ? row.conn_id : null;
  return {
    connectionId: connId || process.env[p.env] || null,
    account: row.account_ref || null,
    source: connId ? "app" : process.env[p.env] ? "env" : null,
  };
}
async function save(provider, patch) {
  if (!db()) throw Object.assign(new Error("DATABASE_URL is not set: connections are saved in the app's Postgres"), { status: 503 });
  const cols = ["conn_id", "conn_name", "status", "auth_url", "account_ref", "account_name", "made_here", "last_error"];
  const keys = cols.filter((k) => patch[k] !== undefined);
  await db().query(
    `INSERT INTO ad_connections (provider, ${keys.join(", ")}, updated_at)
     VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}, now())
     ON CONFLICT (provider) DO UPDATE SET ${keys.map((k) => `${k} = EXCLUDED.${k}`).join(", ")}${keys.length ? ", " : ""}updated_at = now()`,
    [provider, ...keys.map((k) => patch[k])]
  );
  await ensure({ force: true });
}

function assertProvider(provider) {
  if (!PROVIDERS[provider]) throw Object.assign(new Error(`unknown provider ${provider}`), { status: 400 });
  return PROVIDERS[provider];
}

// --- Connect flow (same shape as the AI CRM's) -------------------------------------------------------------
// Start a sign-in on graphed.com. Returns { url } to open in a new tab, or { active: true } when Graphed
// needed no sign-in. The row stays pending until refresh() sees the connection go active.
async function start(provider, { by } = {}) {
  const p = assertProvider(provider);
  const conns = fake?.connections || (await graphed()).connections;
  const r = await conns.start({ slug: p.toolkit, name: `${NAME_PREFIX}${p.label}${by ? ` · ${by}` : ""}` });
  const active = r.status === "active";
  await save(provider, {
    conn_id: r.connectionId, conn_name: `${NAME_PREFIX}${p.label}`, status: active ? "active" : "pending",
    auth_url: r.authorizationUrl || null, made_here: true, last_error: null,
    ...(active ? {} : { account_ref: null, account_name: null }),
  });
  return { url: r.authorizationUrl || null, active };
}
// Use a connection that already exists on the Graphed account (made in the CLI, another app, or graphed.com).
async function use(provider, connId) {
  const p = assertProvider(provider);
  if (!/^con_[0-9a-z]{10,40}$/i.test(String(connId || ""))) throw Object.assign(new Error("bad connection id"), { status: 400 });
  const conns = fake?.connections || (await graphed()).connections;
  const c = await conns.get(connId);
  if (c.toolkit !== p.toolkit) throw Object.assign(new Error(`${connId} is a ${c.toolkit} connection, not ${p.toolkit}`), { status: 400 });
  const active = String(c.status).toLowerCase() === "active";
  const prev = cache.rows[provider];
  await save(provider, {
    conn_id: connId, conn_name: c.name, status: active ? "active" : "pending", auth_url: null, made_here: false, last_error: null,
    ...(prev?.conn_id === connId ? {} : { account_ref: null, account_name: null }),
  });
  return { active };
}
// Ask Graphed for the state of pending sign-ins, then return the status of both providers.
async function refresh() {
  const rows = await ensure({ force: true });
  for (const [provider, row] of Object.entries(rows)) {
    if (row.status !== "pending" || !row.conn_id) continue;
    try {
      const conns = fake?.connections || (await graphed()).connections;
      const st = String((await conns.get(row.conn_id)).status).toLowerCase();
      if (st === "active") await save(provider, { status: "active", auth_url: null, last_error: null });
      else if (["failed", "expired", "disconnected", "revoked"].includes(st)) await save(provider, { status: st });
    } catch (e) {
      await save(provider, { last_error: String(e.message).slice(0, 300) });
    }
  }
  return status();
}
// Forget the provider here. A sign-in this app started is also signed out on Graphed; one borrowed from the
// account stays there for its other users.
async function remove(provider) {
  assertProvider(provider);
  const row = (await ensure({ force: true }))[provider];
  if (!row) return { ok: true };
  let note = "";
  if (row.made_here && row.conn_id) {
    try { await (fake?.connections || (await graphed()).connections).disconnect(row.conn_id); }
    catch (e) { note = `Removed here, but Graphed did not confirm the sign-out (${String(e.message).slice(0, 160)}).`; }
  } else if (row.conn_id) note = "Removed here. It stays on your Graphed account, because it was made outside this app.";
  if (db()) await db().query(`DELETE FROM ad_connections WHERE provider = $1`, [provider]);
  await ensure({ force: true });
  return { ok: true, note };
}
// Active Meta / Google connections on the Graphed account that the app could use instead of a new sign-in.
async function available() {
  const conns = fake?.connections || (await graphed()).connections;
  const r = await conns.list();
  const out = { meta: [], google: [] };
  for (const c of r.connections || []) {
    if (String(c.status).toLowerCase() !== "active") continue;
    for (const [provider, p] of Object.entries(PROVIDERS)) if (c.toolkit === p.toolkit) out[provider].push({ id: c.id, name: c.name });
  }
  return out;
}

// --- Which ad account / customer ---------------------------------------------------------------------------
async function accounts(provider) {
  assertProvider(provider);
  const { connectionId } = current(provider);
  if (!connectionId) throw Object.assign(new Error(`Connect ${PROVIDERS[provider].label} first`), { status: 409 });
  if (provider === "meta") {
    const d = await run("metaads:METAADS_GET_AD_ACCOUNTS", {}, connectionId);
    return (d?.data || d || []).map((a) => ({ id: a.id || `act_${a.account_id}`, name: a.name || a.account_id }));
  }
  const d = await run("googleads:GOOGLEADS_LIST_ACCESSIBLE_CUSTOMERS", {}, connectionId);
  const ids = (d?.resource_names || d?.resourceNames || d || []).map((r) => String(r).replace("customers/", ""));
  return ids.map((id) => ({ id, name: id }));
}
async function setAccount(provider, accountRef, accountName) {
  assertProvider(provider);
  const ref = provider === "meta"
    ? (/^(act_)?\d{1,30}$/.test(String(accountRef)) ? (String(accountRef).startsWith("act_") ? accountRef : `act_${accountRef}`) : null)
    : (/^\d{10}$/.test(String(accountRef).replace(/-/g, "")) ? String(accountRef).replace(/-/g, "") : null);
  if (!ref) throw Object.assign(new Error(provider === "meta" ? "ad account must be act_<digits>" : "customer id must be 10 digits"), { status: 400 });
  if (!cache.rows[provider]?.conn_id) throw Object.assign(new Error(`Connect ${PROVIDERS[provider].label} first`), { status: 409 });
  await save(provider, { account_ref: ref, account_name: String(accountName || ref).slice(0, 120) });
  return { ok: true, account: ref };
}

async function status() {
  const rows = await ensure();
  const out = {};
  for (const [provider, p] of Object.entries(PROVIDERS)) {
    const row = rows[provider] || null;
    const cur = current(provider);
    out[provider] = {
      label: p.label,
      toolkit: p.toolkit,
      connected: Boolean(cur.connectionId),
      source: cur.source,
      status: row?.status || (cur.source === "env" ? "active" : "none"),
      connectionId: cur.connectionId,
      connectionName: row?.conn_name || null,
      authUrl: row?.status === "pending" ? row.auth_url : null,
      account: cur.account || process.env[p.accountEnv] || null,
      accountName: row?.account_name || null,
      lastError: row?.last_error || null,
    };
  }
  return out;
}

module.exports = { PROVIDERS, run, ensure, current, start, use, refresh, remove, available, accounts, setAccount, status, setFake, providerMessage };
