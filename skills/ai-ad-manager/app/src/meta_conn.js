"use strict";

// Meta Graph API calls carried by the Graphed Meta Ads connection (toolkit metaads). meta.js builds Graph
// paths the same way for both transports; this file turns one path + body into the connection's tools.
//
// Reads: every GET becomes metaads:METAADS_GET_OBJECT. An edge read (`act_1/adsets?fields=a,b&limit=200`)
// is sent as Graph field expansion on the parent (`adsets.limit(200){a,b}`), which returns the same
// { data, paging } shape, so callers see no difference.
//
// Writes the connection can express:
//   POST <ad|ad set|campaign> {status}             → METAADS_SET_AD_OBJECT_STATUS   (pause engine, archive)
//   POST <ad>/copies {adset_id, status_option}      → METAADS_COPY_AD_OBJECT (ad)    (clone: bring ads)
//   POST <ad set>/copies {deep_copy, campaign_id?}  → METAADS_COPY_AD_OBJECT (ad_set) (clone: copy ad set)
//   POST <ad set> {targeting?, name?, status?}      → UPDATE_AD_SET_TARGETING + RENAME_AD_OBJECT + status
//   POST act_<id>/advideos {file_url, name}         → METAADS_CREATE_AD_VIDEO
//   GET act_<id>/generatepreviews?creative=…        → METAADS_GENERATE_AD_PREVIEWS
//
// New ads (createAdByCopy): the connector's create-creative action takes only a basic ad, but its copy action
// takes `creative_parameters`, a full creative override. So a new ad is a PAUSED copy of a template ad with the
// whole creative spec as the override (placement rules, url_tags, Instagram identity, features off), renamed,
// read back and compared to the spec. A copy that differs is deleted, never left behind.
// New images (importImage): Meta downloads `image_url` on a throwaway creative and keeps the image in the ad
// account; the hash is read off the creative, then the creative is deleted.
// Not expressible at all: ad set spend caps (no ad set update beyond targeting; the copy action refuses
// overrides on ad sets). Those throw ConnectorGap; meta.js sends them over META_ACCESS_TOKEN when it is set.

const conns = require("./graphed_conn");

class ConnectorGap extends Error {
  constructor(what) {
    super(
      `${what} is not available through the Graphed Meta Ads connection yet. ` +
        "Everything else works through the connection; for this step, also set META_ACCESS_TOKEN " +
        "(graphed secrets set META_ACCESS_TOKEN, then add it to the web service env in graphed.yaml), " +
        "or leave the spend cap off and use the campaign budget."
    );
    this.name = "ConnectorGap";
    this.status = 501;
    this.connectorGap = true;
  }
}

// Split a Graph `fields` value on top-level commas only: "a,b{c,d},e.limit(5){f}" → ["a","b{c,d}","e.limit(5){f}"].
function splitFields(f) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of String(f || "")) {
    if (ch === "{" || ch === "(") depth++;
    if (ch === "}" || ch === ")") depth--;
    if (ch === "," && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Graph field-expansion modifiers accept the same values as query params. Only these keys are passed on:
// the ones meta.js builds. Anything else is refused rather than silently dropped.
const EDGE_PARAMS = new Set(["limit", "after", "before", "level", "time_increment", "time_range", "date_preset", "breakdowns", "filtering", "action_breakdowns"]);
const OBJECT_PARAMS = new Set([]);

function parse(pathAndQuery) {
  const s = String(pathAndQuery);
  const q = s.indexOf("?");
  const path = q < 0 ? s : s.slice(0, q);
  const params = new URLSearchParams(q < 0 ? "" : s.slice(q + 1));
  const [object, edge, extra] = path.split("/");
  if (extra !== undefined) throw new Error(`unsupported Graph path for the connection: ${s.slice(0, 80)}`);
  return { object, edge: edge || null, params };
}

// One GET → the tool input. Exported for tests.
function readRequest(pathAndQuery) {
  const { object, edge, params } = parse(pathAndQuery);
  const fields = params.get("fields");
  if (object === "") {
    const ids = String(params.get("ids") || "").split(",").filter(Boolean);
    return { kind: "ids", ids, fields: fields ? splitFields(fields) : undefined };
  }
  if (!edge) {
    for (const k of params.keys()) if (k !== "fields" && !OBJECT_PARAMS.has(k)) throw new Error(`unsupported Graph param for the connection: ${k}`);
    return { kind: "object", input: { object_id: object, ...(fields ? { fields: splitFields(fields) } : {}) } };
  }
  const mods = [];
  for (const [k, v] of params) {
    if (k === "fields") continue;
    if (!EDGE_PARAMS.has(k)) throw new Error(`unsupported Graph param for the connection: ${k}`);
    mods.push(`.${k}(${v})`);
  }
  return { kind: "edge", edge, input: { object_id: object, fields: [`${edge}${mods.join("")}${fields ? `{${fields}}` : ""}`] } };
}

async function get(pathAndQuery, connectionId) {
  const preview = previewRequest(pathAndQuery);
  if (preview) {
    const d = await conns.run("metaads:METAADS_GENERATE_AD_PREVIEWS", preview, connectionId);
    return { data: (d && (d.data || d.previews)) || (Array.isArray(d) ? d : []) };
  }
  const req = readRequest(pathAndQuery);
  const tool = "metaads:METAADS_GET_OBJECT";
  if (req.kind === "ids") {
    const out = {};
    await Promise.all(req.ids.map(async (id) => {
      out[id] = await conns.run(tool, { object_id: id, ...(req.fields ? { fields: req.fields } : {}) }, connectionId);
    }));
    return out;
  }
  const d = await conns.run(tool, req.input, connectionId);
  if (req.kind === "edge") return (d && d[req.edge]) || { data: [] };
  return d || {};
}

// act_<id>/generatepreviews?ad_format=…&creative=<json> → the preview tool's input, or null. Exported for tests.
function previewRequest(pathAndQuery) {
  const s = String(pathAndQuery);
  const q = s.indexOf("?");
  const [object, edge] = (q < 0 ? s : s.slice(0, q)).split("/");
  if (edge !== "generatepreviews") return null;
  const params = new URLSearchParams(q < 0 ? "" : s.slice(q + 1));
  return { ad_account_id: object, ad_format: params.get("ad_format"), creative: JSON.parse(params.get("creative") || "{}") };
}

// Which connection tool a POST maps to, or null. Exported for tests.
function classify(path, body) {
  const [object, edge] = String(path).split("/");
  const keys = Object.keys(body || {});
  if (edge === "copies") return body && body.adset_id ? "copy_ad" : "copy_ad_set";
  if (edge === "advideos") return body && body.file_url && !body.bytes ? "upload_video" : null;
  if (edge) return null; // adcreatives, ads, adimages
  if (!keys.length) return null;
  if (keys.length === 1 && keys[0] === "status") return "status";
  // An ad set patch the clone writes: targeting is what makes it an ad set (renames of ads are not written here).
  if (keys.includes("targeting") && keys.every((k) => ["targeting", "name", "status"].includes(k))) return "patch_ad_set";
  void object;
  return null;
}
const supportsPost = (path, body) => classify(path, body) !== null;

function gapFor(path, body) {
  const [, edge] = String(path).split("/");
  if (edge === "adcreatives") return "Creating an ad creative";
  if (edge === "ads") return "Creating an ad";
  if (edge === "adimages") return "Uploading an ad image";
  if (body && body.creative) return "Swapping an ad's creative";
  if (body && (body.daily_spend_cap || body.daily_min_spend_target)) return "Setting an ad set spend cap";
  return `This Meta write (${Object.keys(body || {}).join(", ") || "empty body"})`;
}

async function post(path, body, connectionId, { accountId } = {}) {
  const kind = classify(path, body);
  const [object] = String(path).split("/");
  const run = (tool, input) => conns.run(`metaads:METAADS_${tool}`, input, connectionId);
  switch (kind) {
    case "status": {
      await run("SET_AD_OBJECT_STATUS", { object_id: object, status: body.status });
      return { success: true };
    }
    case "copy_ad": {
      const d = await run("COPY_AD_OBJECT", {
        object_id: object, object_type: "ad", destination_parent_id: String(body.adset_id),
        status_option: body.status_option || "PAUSED",
      });
      const id = d.copied_ad_id || (d.ad_object_ids || []).find((m) => m.ad_object_type === "ad")?.copied_id;
      return { ...d, copied_ad_id: id, id };
    }
    case "copy_ad_set": {
      const d = await run("COPY_AD_OBJECT", {
        object_id: object, object_type: "ad_set", deep_copy: Boolean(body.deep_copy),
        status_option: body.status_option || "PAUSED",
        ...(body.campaign_id ? { destination_parent_id: String(body.campaign_id) } : {}),
      });
      const id = d.copied_adset_id || (d.ad_object_ids || []).find((m) => /ad_?set/i.test(m.ad_object_type || ""))?.copied_id;
      return { ...d, copied_adset_id: id, id };
    }
    case "patch_ad_set": {
      if (body.targeting) await run("UPDATE_AD_SET_TARGETING", { ad_set_id: object, targeting: body.targeting });
      if (body.name) await run("RENAME_AD_OBJECT", { object_id: object, object_type: "ad_set", name: body.name });
      if (body.status) await run("SET_AD_OBJECT_STATUS", { object_id: object, status: body.status });
      return { success: true };
    }
    case "upload_video": {
      if (!accountId) throw new Error("no Meta ad account picked");
      const d = await run("CREATE_AD_VIDEO", { ad_account_id: accountId, file_url: body.file_url, ...(body.name ? { name: body.name } : {}) });
      return { ...d, id: d.id || d.video_id };
    }
    default:
      throw new ConnectorGap(gapFor(path, body));
  }
}

// ---- New ads by copying a template ----------------------------------------------------------------

// Fields that decide what a viewer sees and where the click goes. Exported for tests.
function creativeShape(c) {
  const afs = c.asset_feed_spec || {};
  const oss = c.object_story_spec || {};
  const ld = oss.link_data || {};
  const vd = oss.video_data || {};
  const sorted = (a) => [...new Set(a.filter(Boolean))].sort();
  return {
    url_tags: c.url_tags || null,
    images: sorted((afs.images || []).map((i) => i.hash).concat(ld.image_hash || [], ld.picture ? ["<picture>"] : [], vd.image_hash || [])),
    videos: sorted((afs.videos || []).map((v) => v.video_id).concat(vd.video_id || [])),
    titles: sorted((afs.titles || []).map((t) => t.text).concat(ld.name || vd.title || [])),
    bodies: sorted((afs.bodies || []).map((b) => b.text).concat(ld.message || vd.message || [])),
    links: sorted((afs.link_urls || []).map((l) => l.website_url).concat(ld.link || (vd.call_to_action && vd.call_to_action.value && vd.call_to_action.value.link) || [])),
    rules: (afs.asset_customization_rules || []).length,
    page: oss.page_id || null,
  };
}

// What differs between the spec we asked for and the creative Meta made. Exported for tests.
// Meta can normalize a link (a trailing slash) and re-mint video ids, so those compare loosely.
function creativeDiffs(spec, made) {
  const a = creativeShape(spec);
  const b = creativeShape(made);
  const norm = (k, v) => (k === "links" ? v.map((u) => String(u).replace(/\/(\?|$)/, "$1")) : v);
  const diffs = [];
  for (const k of Object.keys(a)) {
    if (k === "videos" && a.videos.length === b.videos.length) continue;
    if (k === "images" && a.images.includes("<picture>")) continue; // a picture URL becomes a hash on Meta's side
    if (k === "page" && !a.page) continue;
    if (JSON.stringify(norm(k, a[k])) !== JSON.stringify(norm(k, b[k]))) diffs.push(`${k}: asked ${JSON.stringify(a[k])}, made ${JSON.stringify(b[k])}`);
  }
  return diffs;
}

const CREATIVE_READ = "creative{id,name,url_tags,object_story_spec,asset_feed_spec,instagram_user_id,degrees_of_freedom_spec}";

// Copy `templateAdId` into `adSetId` PAUSED with `creative` as the full override, rename it to `name`, check
// what Meta made, then set `status`. Returns { adId, creativeId, templateAdId }.
async function createAdByCopy({ templateAdId, adSetId, name, status = "PAUSED", creative }, connectionId) {
  const run = (tool, input) => conns.run(`metaads:METAADS_${tool}`, input, connectionId);
  const { name: _creativeName, ...params } = creative || {};
  void _creativeName;
  const d = await run("COPY_AD_OBJECT", {
    object_id: String(templateAdId), object_type: "ad", destination_parent_id: String(adSetId),
    status_option: "PAUSED", creative_parameters: params,
  });
  const adId = d.copied_ad_id || (d.ad_object_ids || []).find((m) => m.ad_object_type === "ad")?.copied_id;
  if (!adId) throw new Error("the Meta copy returned no ad id");
  const drop = async (why) => {
    await run("DELETE_AD_OBJECT", { object_id: String(adId), object_type: "AD" }).catch(() => {});
    const err = new Error(`The new ad did not come out as specified, so it was deleted: ${why}`);
    err.status = 502;
    throw err;
  };
  let back;
  try {
    back = await run("GET_OBJECT", { object_id: String(adId), fields: ["id", CREATIVE_READ] });
  } catch (e) {
    return drop(`could not read it back (${e.message})`);
  }
  const made = (back && back.creative) || {};
  const diffs = creativeDiffs(params, made);
  if (diffs.length) return drop(diffs.join("; "));
  if (name) await run("RENAME_AD_OBJECT", { object_id: String(adId), object_type: "ad", name: String(name) });
  if (status && status !== "PAUSED") await run("SET_AD_OBJECT_STATUS", { object_id: String(adId), status });
  return { id: adId, adId, creativeId: made.id || null, templateAdId: String(templateAdId) };
}

// Bring an image into the ad account from a URL Meta can download. Returns its image hash.
async function importImage(url, { accountId, pageId }, connectionId) {
  if (!accountId) throw new Error("no Meta ad account picked");
  if (!pageId) throw new Error("No Facebook Page resolved for this ad account (set META_PAGE_ID).");
  const run = (tool, input) => conns.run(`metaads:METAADS_${tool}`, input, connectionId);
  const c = await run("CREATE_AD_CREATIVE", {
    account_id: accountId,
    name: "AI Ad Manager image import (deleted after use)",
    creative: { type: "IMAGE", page_id: String(pageId), image_url: String(url), website_url: "https://www.facebook.com", message: "image import", call_to_action: "NO_BUTTON" },
  });
  const id = c && (c.id || c.creative_id);
  if (!id) throw new Error("Meta returned no creative for the image import");
  try {
    const r = await run("GET_OBJECT", { object_id: String(id), fields: ["image_hash", "object_story_spec{link_data{image_hash}}"] });
    const hash = (r && (r.image_hash || r.object_story_spec?.link_data?.image_hash)) || null;
    if (!hash) throw new Error("Meta returned no image hash for the imported image");
    return hash;
  } finally {
    await run("DELETE_AD_OBJECT", { object_id: String(id), object_type: "AD_CREATIVE" }).catch(() => {});
  }
}

module.exports = {
  get, post, supportsPost, classify, readRequest, previewRequest, splitFields, ConnectorGap,
  createAdByCopy, importImage, creativeShape, creativeDiffs,
};
