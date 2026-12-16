"use strict";

// One place for every account-specific value (clients/sources.json). The rest of
// the code reads schema names, the counted Meta conversion and the HubSpot
// attribution fields from here, so pointing the app at another Graphed account
// is a config change, not a code change.

const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "clients", "sources.json");
const cfg = JSON.parse(fs.readFileSync(FILE, "utf8"));

const IDENT = /^[a-z][a-z0-9_]*$/;
function ident(v, name) {
  if (v == null) return null;
  if (!IDENT.test(v)) throw new Error(`clients/sources.json: ${name} must be a plain SQL name, got ${JSON.stringify(v)}`);
  return v;
}

const w = cfg.warehouse || {};
const hs = cfg.hubspot || {};
const disp = hs.display || {};

module.exports = {
  raw: cfg,
  brand: { name: "Your company", site: "", default_cta: "Learn more", ...(cfg.brand || {}) },
  META: ident(w.meta, "warehouse.meta"),
  META_ARCHIVE: ident(w.meta_archive, "warehouse.meta_archive"),
  META_SINCE: w.meta_archive && /^\d{4}-\d{2}-\d{2}$/.test(w.meta_archive_before || "") ? w.meta_archive_before : null,
  GOOGLE: ident(w.google_ads, "warehouse.google_ads"),
  HUBSPOT: ident(w.hubspot, "warehouse.hubspot"),
  META_CONVERSION: String((cfg.meta || {}).conversion_action || "").replace(/[^a-zA-Z0-9_.]/g, ""),
  META_CONVERSION_LABEL: (cfg.meta || {}).conversion_label || "Conversions",
  META_LAUNCH_DATE: /^\d{4}-\d{2}-\d{2}$/.test((cfg.meta || {}).launch_date || "") ? cfg.meta.launch_date : "2020-01-01",
  hubspot: {
    mode: hs.mode === "any" ? "any" : "first",
    channelValues: hs.channel_values || {},
    firstSourceField: ident(hs.first_source_field, "hubspot.first_source_field"),
    sourceField: ident(hs.source_field, "hubspot.source_field"),
    qualifiedDateField: ident(hs.qualified_date_field, "hubspot.qualified_date_field"),
    display: {
      sourceDetail1: ident(disp.source_detail_1, "hubspot.display.source_detail_1"),
      firstSourceDetail1: ident(disp.first_source_detail_1, "hubspot.display.first_source_detail_1"),
      sourceDetail2: ident(disp.source_detail_2, "hubspot.display.source_detail_2"),
      firstSourceDetail2: ident(disp.first_source_detail_2, "hubspot.display.first_source_detail_2"),
      utmContent: ident(disp.utm_content, "hubspot.display.utm_content"),
    },
  },
};
