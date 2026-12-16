#!/usr/bin/env node
"use strict";

// complete-sizes.js — add the missing 9:16 / 1.91:1 renders to creatives that are
// ALREADY in the library, then flip them to built:true.
//
// Fills the gap between the two existing bridges: stage-creative.js CREATES rows
// (and refuses built:true on a partial set), stage-launch.js pushes. Nothing could
// take a square-only row that later got its resizes and complete it in place — the
// only options were a duplicate row or hand-editing the DB.
//
// `built` means "has the complete 3-size set, shippable" (README) and it
// is what gates Push to Meta / Send to Design in the library UI *and* the server-side
// POST /api/creatives/:id/push. So this refuses built:true unless all three are present,
// exactly like stage-creative.js.
//
// Usage:
//   node bin/complete-sizes.js --manifest <sizes.json> [--dry]
//
// Manifest: { "updates": [ { "id": 84, "images": { "vertical": "/abs.png",
//   "horizontal": "/abs.png" }, "built": true } ] }
// Existing image_keys are preserved and merged, never replaced wholesale.

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const APP_URL = require("./_app").appUrl();
const SIZES = ["square", "vertical", "horizontal"];

function die(m) { console.error(`✗ ${m}`); process.exit(1); }

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const k = argv[i].slice(2), n = argv[i + 1];
    if (n === undefined || n.startsWith("--")) a[k] = true; else { a[k] = n; i++; }
  }
  return a;
}

function graphedLaunchUrl() {
  const json = execFileSync("graphed", ["services", "list", "--format", "json"], { encoding: "utf8" });
  const svc = JSON.parse(json).services.find((s) => s.name === "web");
  if (!svc || !svc.launch_url) throw new Error("could not resolve web service launch_url");
  return svc.launch_url;
}
function newSession() {
  const jar = require("./_app").cookieJar("completesizes");
  execFileSync("curl", ["-sf", "-c", jar, "-L", graphedLaunchUrl(), "-o", "/dev/null"]);
  return jar;
}
function appGet(jar, p) {
  return JSON.parse(execFileSync("curl", ["-sf", "-b", jar, `${APP_URL}${p}`], { encoding: "utf8" }));
}
function appSend(jar, method, p, body) {
  return JSON.parse(execFileSync("curl", ["-sf", "-b", jar, "-X", method,
    "-H", "Content-Type: application/json", "-d", JSON.stringify(body), `${APP_URL}${p}`],
    { encoding: "utf8" }));
}
function uploadSizes(jar, name, images) {
  const present = Object.keys(images).filter((s) => SIZES.includes(s));
  const { uploads } = appSend(jar, "POST", "/api/creative/upload-url",
    { name, sizes: present, contentType: "image/png" });
  if (!Array.isArray(uploads) || uploads.length !== present.length) {
    throw new Error(`upload-url returned ${uploads ? uploads.length : 0} urls for ${present.length} sizes`);
  }
  const keys = {};
  uploads.forEach((u, i) => {
    execFileSync("curl", ["-sf", "-X", "PUT", "-H", "Content-Type: image/png",
      "--upload-file", images[present[i]], u.uploadUrl, "-o", "/dev/null"]);
    keys[present[i]] = u.key;
  });
  return keys;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.manifest !== "string") die("--manifest <file.json> is required");
  if (!fs.existsSync(args.manifest)) die(`manifest not found: ${args.manifest}`);
  const updates = (JSON.parse(fs.readFileSync(args.manifest, "utf8")).updates) || [];
  if (!updates.length) die("manifest has no `updates`");

  // validate every file before touching the network
  for (const u of updates) {
    if (!u.id) die("each update needs an `id`");
    for (const s of Object.keys(u.images || {})) {
      if (!SIZES.includes(s)) die(`#${u.id}: unknown size "${s}"`);
      const p = path.resolve(u.images[s]);
      if (!fs.existsSync(p)) die(`#${u.id}: ${s} not found: ${p}`);
      u.images[s] = p;
    }
  }

  const jar = newSession();
  console.log(`▸ ${updates.length} creative(s) → ${APP_URL}/api/creatives/:id\n`);

  for (const u of updates) {
    const cur = appGet(jar, `/api/creatives/${u.id}`);   // NB: bare object, not {creative}
    if (!cur) die(`#${u.id}: not found`);
    const existing = (cur.image_keys && typeof cur.image_keys === "object") ? cur.image_keys : {};
    const adding = Object.keys(u.images || {});
    const after = SIZES.filter((s) => existing[s] || adding.includes(s));
    const missing = SIZES.filter((s) => !after.includes(s));

    console.log(`→ #${u.id} ${cur.name}`);
    console.log(`    have:   ${SIZES.filter((s) => existing[s]).join(", ") || "none"}`);
    console.log(`    adding: ${adding.join(", ") || "none"}`);

    if (missing.length && u.built === true) {
      die(`#${u.id} ${cur.name}: refusing built:true — would still be missing ${missing.join("+")}.\n` +
          `  built means "complete 3-size set, shippable" and gates Push to Meta.\n` +
          `  Render the missing size(s) first, or drop built from this entry.`);
    }
    if (args.dry) { console.log(`    would be: ${after.length}/3, built:${Boolean(u.built)}  [--dry]\n`); continue; }

    const uploaded = adding.length ? uploadSizes(jar, cur.name, u.images) : {};
    for (const [s, k] of Object.entries(uploaded)) console.log(`    ${s}: ${k}`);

    const body = { image_keys: { ...existing, ...uploaded } };
    if (u.built !== undefined) body.built = u.built;
    appSend(jar, "PATCH", `/api/creatives/${u.id}`, body);

    const back = appGet(jar, `/api/creatives/${u.id}`);  // NB: bare object, not {creative}
    const have = SIZES.filter((s) => back.image_keys && back.image_keys[s]);
    const ok = have.length === 3 && back.built === true;
    console.log(`  ${ok ? "✓" : "•"} #${back.id} ${back.name}: ${have.length}/3 (${have.join(", ")}), built=${back.built}, status=${back.status}\n`);
  }
  if (!args.dry) console.log(`  library: ${APP_URL}/#library`);
}

main();
