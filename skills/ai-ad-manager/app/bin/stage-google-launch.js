#!/usr/bin/env node
"use strict";

// stage-google-launch.js — LOCAL glue between /ad-copy and the cloud app for the
// Google Ads channel. The sibling of stage-launch.js (which handles Meta image
// ads). A Responsive Search Ad is text-only, so there's no image upload — this
// just resolves RSA copy (from an /ad-copy TSV, a JSON file, or explicit flags),
// assembles a channel:"google" launch package, and POSTs it to the private cloud
// app via the Graphed auth cookie as a pending_approval launch. A person then
// reviews / edits / approves in the app's Approvals view.
//
// Usage:
//   node bin/stage-google-launch.js --tsv <adcopy.tsv> --name <ad_name> \
//        [--link <url>] [--path1 <p>] [--path2 <p>] [--adgroup <id>] [--print]
//
//   node bin/stage-google-launch.js --name my-rsa \
//        --headlines "CRM for small teams|Set up in 10 minutes|Free 14-day trial" \
//        --descriptions "Track every deal in one place.|Start free, no card needed." \
//        [--link <url>] [--print]
//
//   node bin/stage-google-launch.js --json <copy.json> --name my-rsa   # {headlines:[],descriptions:[],path1,path2,link}
//
// --print : print the resolved package WITHOUT posting (validates parsing while
//           the app gateway is down).
//
// TSV parsing: any column named Google_H1..Google_H15 (or google-h1, Google_Headline1…)
// becomes a headline; Google_D1..Google_D4 (google-d1, Google_Description1…) a
// description, ordered by their trailing number. RSA needs ≥3 headlines + ≥2
// descriptions (the cloud app enforces this too).

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

// APP_URL is checked only when posting, so --print works without it.
const APP_URL = require("./_app").appUrl({ optional: true });
const DEFAULT_LINK = require("./_app").brandSite();

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) args[key] = true;
      else { args[key] = next; i++; }
    }
  }
  return args;
}
function die(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// --- copy resolution ---------------------------------------------------------
// Classify a TSV header cell as an RSA headline/description slot and return its
// index number, so H1..H15 / D1..D4 come out in order.
function rsaSlot(header) {
  const h = header.trim().toLowerCase().replace(/[\s_-]+/g, "");
  let m = h.match(/^google?h(?:ead(?:line)?)?(\d+)$/);
  if (m) return { kind: "headline", n: Number(m[1]) };
  m = h.match(/^google?d(?:esc(?:ription)?)?(\d+)$/);
  if (m) return { kind: "description", n: Number(m[1]) };
  return null;
}

function copyFromTsv(tsvPath, adName) {
  const lines = fs.readFileSync(tsvPath, "utf8").split(/\r?\n/).filter(Boolean);
  if (!lines.length) return null;
  const header = lines[0].split("\t");
  const iName = header.findIndex((c) => /^ad[_-]?name$/i.test(c.trim()));
  const slots = header.map(rsaSlot);
  const iLink = header.findIndex((c) => /^(final[_-]?url|link|landing[_-]?page)$/i.test(c.trim()));
  const iP1 = header.findIndex((c) => /^(google[_-]?)?path1$/i.test(c.trim()));
  const iP2 = header.findIndex((c) => /^(google[_-]?)?path2$/i.test(c.trim()));
  const want = String(adName || "").toLowerCase();
  for (const line of lines.slice(1)) {
    const cells = line.split("\t");
    if (iName >= 0 && cells[iName] && cells[iName].toLowerCase() === want) {
      const heads = [], descs = [];
      slots.forEach((s, i) => {
        const v = (cells[i] || "").trim();
        if (!s || !v) return;
        (s.kind === "headline" ? heads : descs).push({ n: s.n, v });
      });
      heads.sort((a, b) => a.n - b.n);
      descs.sort((a, b) => a.n - b.n);
      return {
        headlines: heads.map((x) => x.v),
        descriptions: descs.map((x) => x.v),
        link: iLink >= 0 ? cells[iLink] : undefined,
        path1: iP1 >= 0 ? cells[iP1] : undefined,
        path2: iP2 >= 0 ? cells[iP2] : undefined,
      };
    }
  }
  return null;
}

// Split a "a|b|c" (or newline-separated) flag value into a trimmed list.
function splitList(v) {
  return String(v).split(/[|\n]/).map((s) => s.trim()).filter(Boolean);
}

function resolveCopy(args) {
  let copy = {};
  if (args.tsv) {
    const row = copyFromTsv(args.tsv, args.name);
    if (!row) die(`no TSV row matched ad_name="${args.name}" in ${args.tsv}`);
    copy = row;
  } else if (args.json) {
    copy = JSON.parse(fs.readFileSync(args.json, "utf8"));
  }
  if (typeof args.headlines === "string") copy.headlines = splitList(args.headlines);
  if (typeof args.descriptions === "string") copy.descriptions = splitList(args.descriptions);
  if (typeof args.path1 === "string") copy.path1 = args.path1;
  if (typeof args.path2 === "string") copy.path2 = args.path2;
  if (typeof args.link === "string") copy.link = args.link;
  copy.headlines = (copy.headlines || []).filter(Boolean);
  copy.descriptions = (copy.descriptions || []).filter(Boolean);
  copy.link = copy.link || DEFAULT_LINK;
  return copy;
}

// --- app POST via Graphed auth cookie (same recipe as stage-launch.js) -------
function graphedLaunchUrl() {
  const json = execFileSync("graphed", ["services", "list", "--format", "json"], { encoding: "utf8" });
  const svc = JSON.parse(json).services.find((s) => s.name === "web");
  if (!svc || !svc.launch_url) throw new Error("could not resolve web service launch_url from `graphed services list`");
  return svc.launch_url;
}
function postLaunch(pkg) {
  const jar = require("./_app").cookieJar("stagegoogle");
  execFileSync("curl", ["-sf", "-c", jar, "-L", graphedLaunchUrl(), "-o", "/dev/null"]);
  const out = execFileSync(
    "curl",
    ["-sf", "-b", jar, "-X", "POST", "-H", "Content-Type: application/json",
     "-d", JSON.stringify(pkg), `${APP_URL}/api/launch`],
    { encoding: "utf8" }
  );
  try { fs.unlinkSync(jar); } catch {}
  return JSON.parse(out);
}

// --- main --------------------------------------------------------------------
function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.name) die("--name <ad-name> is required");
  const copy = resolveCopy(args);

  // Local pre-check mirroring the cloud app's rules (fail fast before POST).
  // A trailing pin tag ("… [H1]" / "… [D1]") is parsed by the cloud app
  // (src/google.js normalizeAssets) and never reaches Google as text, so strip
  // it before the length pre-check — same regex as the app.
  const PIN_TAG = /\s*\[(H[1-3]|D[1-2])\]\s*$/i;
  const overH = copy.headlines.filter((h) => h.replace(PIN_TAG, "").trim().length > 30);
  const overD = copy.descriptions.filter((d) => d.replace(PIN_TAG, "").trim().length > 90);
  if (copy.headlines.length < 3) die(`need ≥3 headlines, got ${copy.headlines.length}`);
  if (copy.descriptions.length < 2) die(`need ≥2 descriptions, got ${copy.descriptions.length}`);
  if (overH.length) die(`headline(s) over 30 chars: ${overH.map((h) => `"${h}" (${h.length})`).join(", ")}`);
  if (overD.length) die(`description(s) over 90 chars: ${overD.map((d) => `"${d}" (${d.length})`).join(", ")}`);

  const pkg = {
    channel: "google",
    name: args.name,
    headlines: copy.headlines,
    descriptions: copy.descriptions,
    link: copy.link,
    path1: copy.path1 || null,
    path2: copy.path2 || null,
    // --paused → land PAUSED even under the ACTIVE-on-approve default (safe first test).
    paused: Boolean(args.paused),
  };
  if (typeof args.adgroup === "string") pkg.adGroupId = args.adgroup;

  console.log(`\n▸ ${args.name}  (Google RSA)`);
  console.log(`  headlines (${copy.headlines.length}):`);
  copy.headlines.forEach((h) => console.log(`    · ${h}  [${h.length}]`));
  console.log(`  descriptions (${copy.descriptions.length}):`);
  copy.descriptions.forEach((d) => console.log(`    · ${d}  [${d.length}]`));
  console.log(`  final URL: ${copy.link}`);
  if (pkg.path1 || pkg.path2) console.log(`  display path: /${pkg.path1 || ""}${pkg.path2 ? "/" + pkg.path2 : ""}`);
  console.log(`  ad group: ${pkg.adGroupId || "(app default — set GOOGLE_DEFAULT_AD_GROUP_ID or pass --adgroup)"}`);
  console.log(`  on approve: ${pkg.paused ? "PAUSED (won't serve until you activate in Google)" : "ACTIVE (serves + spends immediately)"}`);

  if (args.print) {
    console.log(`\n(--print) package (NOT posted):\n${JSON.stringify(pkg, null, 2)}`);
    return;
  }

  if (!APP_URL) require("./_app").appUrl(); // exits with a clear message
  if (!pkg.link && !(pkg.copy && pkg.copy.link)) die("no --link given and clients/sources.json brand.site is empty");
  console.log(`\n→ posting launch to ${APP_URL}/api/launch …`);
  let res;
  try {
    res = postLaunch(pkg);
  } catch (e) {
    die(`POST failed (app gateway may be down): ${e.message}\n  Re-run with --print to stage without posting.`);
  }
  if (res.error) die(`app rejected the launch: ${res.error}`);
  const id = res.launch && res.launch.id;
  console.log(`✓ launch #${id} created (status: ${res.launch && res.launch.status}, actuatorLive: ${res.actuatorLive})`);
  console.log(`  review/approve in the app's Approvals view (#approvals).`);
}

main();
