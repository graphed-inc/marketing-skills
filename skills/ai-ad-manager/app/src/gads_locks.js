"use strict";

// gads_locks.js — the two locks every Google Ads write outside the daily agent
// must pass (setup build, adjustments): ACTUATOR_LIVE=true (the app-wide write
// lock, same as Meta and Reddit) AND `writes.enabled: true` in the Google Ads
// client config (the agent's own lock). Either one off = plan / validate only.

const fs = require("fs");
const path = require("path");
const google = require("./google");

const ROOT = path.join(__dirname, "..");

function clientConfig() {
  const p = path.join(ROOT, process.env.GOOGLE_ADS_CONFIG_PATH || "clients/google-ads/client.config.json");
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function agentWritesEnabled() {
  try {
    const c = clientConfig();
    return Boolean(c && c.writes && c.writes.enabled === true);
  } catch {
    return false;
  }
}

// Null when an apply may send real mutates; otherwise the reason it may not.
function applyRefusal() {
  const off = [];
  if (!google.live()) off.push("ACTUATOR_LIVE is not true");
  if (!agentWritesEnabled()) off.push("writes.enabled is false in the Google Ads client config");
  return off.length ? `Google Ads writes are locked (${off.join("; ")}). Use plan or validate, or arm both locks first.` : null;
}

module.exports = { clientConfig, agentWritesEnabled, applyRefusal };
