"use strict";

// Google Ads REST calls carried by the Graphed Google Ads connection (toolkit googleads). google.js and the
// daily agent speak the REST shapes (googleAds:search, googleAds:mutate, <resource>:mutate, camelCase JSON);
// this file maps them onto the connection's two generic tools and back:
//   googleAds:search                 → googleads:GOOGLEADS_SEARCH_GAQL   (one page per call, page_token)
//   googleAds:mutate, <res>:mutate   → googleads:GOOGLEADS_BATCH_MUTATE  (mutate_operations, one family each)
// The tools take and return snake_case. Requests are sent with snake_case keys (proto JSON accepts both);
// responses are turned back into the camelCase REST shape so callers do not change. Values are untouched:
// enum values, resource names and field-mask strings pass through as written.

const conns = require("./graphed_conn");

const isPlain = (v) => v && typeof v === "object" && !Array.isArray(v);
const snake = (k) => k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
const camel = (k) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
function mapKeys(v, fn) {
  if (Array.isArray(v)) return v.map((x) => mapKeys(x, fn));
  if (!isPlain(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) out[fn(k)] = mapKeys(x, fn);
  return out;
}
const toSnake = (v) => mapKeys(v, snake);
const toCamel = (v) => mapKeys(v, camel);

// REST resource endpoint (customers/{id}/<endpoint>:mutate) → BATCH_MUTATE operation family.
const FAMILY = {
  adGroupAds: "ad_group_ad_operation",
  adGroups: "ad_group_operation",
  adGroupCriteria: "ad_group_criterion_operation",
  adGroupAssets: "ad_group_asset_operation",
  ads: "ad_operation",
  assets: "asset_operation",
  campaigns: "campaign_operation",
  campaignBudgets: "campaign_budget_operation",
  campaignCriteria: "campaign_criterion_operation",
  campaignAssets: "campaign_asset_operation",
  campaignSharedSets: "campaign_shared_set_operation",
  sharedSets: "shared_set_operation",
  sharedCriteria: "shared_criterion_operation",
  labels: "label_operation",
};

// One REST call → { tool, input, shape }. Exported for tests.
function request(path, body, customerId) {
  const cid = customerId ? { customer_id: String(customerId) } : {};
  if (path === "googleAds:search") {
    return {
      tool: "googleads:GOOGLEADS_SEARCH_GAQL",
      input: { query: body.query, ...(body.pageToken ? { page_token: body.pageToken } : {}), ...cid },
      shape: "search",
    };
  }
  const flags = (b) => ({
    ...(b.validateOnly ? { validate_only: true } : {}),
    ...(b.partialFailure ? { partial_failure: true } : {}),
  });
  if (path === "googleAds:mutate") {
    const ops = (body.mutateOperations || []).map((op) => {
      const [[family, inner]] = Object.entries(op);
      return { [snake(family)]: toSnake(inner) };
    });
    return { tool: "googleads:GOOGLEADS_BATCH_MUTATE", input: { mutate_operations: ops, ...flags(body), ...cid }, shape: "mutate" };
  }
  const m = /^(\w+):mutate$/.exec(path);
  if (m && FAMILY[m[1]]) {
    const family = FAMILY[m[1]];
    const ops = (body.operations || []).map((op) => ({ [family]: toSnake(op) }));
    return { tool: "googleads:GOOGLEADS_BATCH_MUTATE", input: { mutate_operations: ops, ...flags(body), ...cid }, shape: "resource" };
  }
  throw new Error(`Google Ads call ${path} is not mapped to the Graphed connection`);
}

// Tool output → the REST response the caller expects.
function response(shape, d) {
  const c = toCamel(d || {});
  if (shape === "search") return { results: c.results || [], ...(c.nextPageToken ? { nextPageToken: c.nextPageToken } : {}) };
  const responses = c.mutateOperationResponses || [];
  if (shape === "mutate") return { mutateOperationResponses: responses, ...(c.partialFailureError ? { partialFailureError: c.partialFailureError } : {}) };
  // <resource>:mutate answers { results: [{ resourceName }] }: unwrap each one-family response.
  return {
    results: responses.map((r) => (isPlain(r) ? Object.values(r)[0] : r) || {}),
    ...(c.partialFailureError ? { partialFailureError: c.partialFailureError } : {}),
  };
}

async function post(path, body, connectionId, { customerId } = {}) {
  const req = request(path, body || {}, customerId);
  try {
    return response(req.shape, await conns.run(req.tool, req.input, connectionId));
  } catch (e) {
    // Same shape google.toError gives the REST path: err.google carries the detail.
    e.google = e.provider || null;
    throw e;
  }
}

module.exports = { post, request, response, toSnake, toCamel, FAMILY };
