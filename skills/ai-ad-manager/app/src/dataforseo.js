"use strict";

// DataForSEO client — the account's own DataForSEO login (optional), used for
// keyword research, SERP, AI-search (AEO) and backlink data anywhere in the app.
//
// Auth is HTTP Basic with DATAFORSEO_AUTH = base64("login:api_password"), set via
// `graphed secrets set DATAFORSEO_AUTH`. The API
// password is NOT the dashboard login password — it's on app.dataforseo.com/api-access.
//
// Without it the google-ads agent reaches DataForSEO through Graphed's shared
// tool catalog (`graphed.tools.run("dataforseo:…")`), which exposes a few
// endpoints. With DATAFORSEO_AUTH set, callers go direct; without it they fall
// back to the catalog, so a missing secret degrades instead of breaking.
//
// Every endpoint takes an ARRAY of task objects with snake_case fields
// (location_code, language_code) and returns { status_code, tasks: [{ status_code,
// result }] }. 20000 = ok at both levels; a 200 HTTP response can still carry a
// failed task, so both levels are checked.

const API = "https://api.dataforseo.com/v3";

function configured() {
  return Boolean(process.env.DATAFORSEO_AUTH);
}

// locationCode → location_code, so callers can pass the camelCase shape the
// Graphed catalog takes and hit either backend with the same input.
function snakeKeys(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    out[k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())] = v;
  }
  return out;
}

/**
 * POST one task to a DataForSEO endpoint and return the full envelope.
 * `path` is everything after /v3/, e.g. "dataforseo_labs/google/keyword_ideas/live".
 */
async function call(path, task) {
  const auth = process.env.DATAFORSEO_AUTH;
  if (!auth) throw new Error("DATAFORSEO_AUTH is not set");
  const res = await fetch(`${API}/${path.replace(/^\/+/, "")}`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify([snakeKeys(task)]),
  });
  const body = await res.json().catch(() => null);
  // Always surface the codes: DataForSEO can answer "Ok." at the top level while
  // the task itself failed (e.g. 40200 Payment Required), and the message alone
  // hides which level broke.
  if (!res.ok || !body || body.status_code !== 20000) {
    const msg = body?.status_message || "no body";
    throw new Error(`DataForSEO ${path}: HTTP ${res.status} · status ${body?.status_code ?? "?"} · ${msg}`);
  }
  const failed = (body.tasks || []).find((t) => t.status_code !== 20000);
  if (failed) throw new Error(`DataForSEO ${path}: task status ${failed.status_code} · ${failed.status_message}`);
  return body;
}

// Graphed catalog tool name → direct endpoint, for callers that still speak the
// catalog's names (google-ads/core/google-ads/research.ts).
const CATALOG_ENDPOINTS = {
  "dataforseo:google_ads.keywords_for_site.live": "keywords_data/google_ads/keywords_for_site/live",
  "dataforseo:labs.keyword_ideas.live": "dataforseo_labs/google/keyword_ideas/live",
};

function endpointForCatalogTool(tool) {
  return CATALOG_ENDPOINTS[tool] || null;
}

module.exports = { configured, call, endpointForCatalogTool, snakeKeys };
