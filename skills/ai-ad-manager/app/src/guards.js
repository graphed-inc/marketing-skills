"use strict";

// guards.js — small input checks shared by server.js, db.js and meta.js. Pure
// functions, so test/app.test.js covers them without a server or a database.

// Meta object ids (ads, ad sets, campaigns, audiences, videos) are digits only.
// They go into Graph API paths, so anything else ("123/../me", "act_1?fields=")
// would let a caller reach a different Graph object than the route names.
function isMetaId(v) {
  return typeof v === "string" || typeof v === "number" ? /^\d{1,30}$/.test(String(v)) : false;
}

// Ad account ids may carry the act_ prefix.
function isMetaAccountId(v) {
  return /^(act_)?\d{1,30}$/.test(String(v ?? ""));
}

// Object-storage keys this app may hand out or read: only its own creative and
// reference objects, never an arbitrary bucket path. Same rule as
// /api/storage/image, plus no ".." segment.
const STORAGE_KEY_RE = /^(creatives|references)\/[A-Za-z0-9._\-/]+$/;
function isStorageKey(v) {
  return typeof v === "string" && v.length <= 512 && STORAGE_KEY_RE.test(v) && !v.split("/").includes("..");
}

// Every storage key inside a value that is a key, a {size: key} map or a list.
// Returns the first bad one (or null when all are fine). null/undefined pass.
function badStorageKey(value) {
  if (value == null || value === "") return null;
  if (typeof value === "string") return isStorageKey(value) ? null : value;
  if (Array.isArray(value)) {
    for (const v of value) { const b = badStorageKey(v); if (b !== null) return b; }
    return null;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value)) { const b = badStorageKey(v); if (b !== null) return b; }
    return null;
  }
  return String(value);
}

// Upload content types the presigned PUT routes accept: images and videos only.
function isMediaContentType(v) {
  return /^(image|video)\/[a-z0-9][a-z0-9.+-]{0,63}$/i.test(String(v || ""));
}

// CSRF: a state-changing /api request from a browser page on another site.
// Browsers send Sec-Fetch-Site on every request; server-to-server callers (the
// bin/ tools, curl, cron) send neither it nor Origin, so they pass.
// Returns a reason string when the request must be refused, else null.
function csrfProblem({ method, path, headers }) {
  const m = String(method || "GET").toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return null;
  if (!String(path || "").startsWith("/api/")) return null;
  const h = headers || {};
  const site = String(h["sec-fetch-site"] || "").toLowerCase();
  if (site === "cross-site") return "cross-site request refused";
  // The browser sets this itself; a page cannot fake it. Trusting it also keeps
  // same-origin calls working behind a proxy that rewrites the Host header.
  if (site === "same-origin") return null;
  const origin = h.origin;
  const extra = String(process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (origin && extra.includes(origin)) return null;
  if (origin && origin !== "null") {
    let originHost;
    try { originHost = new URL(origin).host.toLowerCase(); } catch { return "bad Origin header"; }
    const hosts = [h.host, h["x-forwarded-host"]]
      .flatMap((x) => String(x || "").split(","))
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    if (!hosts.includes(originHost)) return `Origin ${origin} does not match this host`;
  } else if (origin === "null") {
    return "opaque Origin refused";
  }
  return null;
}

module.exports = { isMetaId, isMetaAccountId, isStorageKey, badStorageKey, isMediaContentType, csrfProblem, STORAGE_KEY_RE };
