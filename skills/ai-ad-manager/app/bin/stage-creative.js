#!/usr/bin/env node
"use strict";

// stage-creative.js — LOCAL bridge from a finished ad folder into the CREATIVE LIBRARY.
//
// The sibling `stage-launch.js` posts straight to /api/launch (a push attempt).
// This posts to /api/creatives (the durable library) instead — the thing
// a creative skill writes to and the dashboard's "Creative library" reads. Until
// it, local ad build / resize output had no way into the library except by going
// straight to a launch.
//
// It uploads each present size to object storage via a presigned PUT (same as
// stage-launch), then POSTs one creative row per entry in a manifest.
//
// Usage:
//   node bin/stage-creative.js --manifest <creatives.json> [--print] [--dry]
//
//   --print : upload + print the resolved payloads, but do NOT create rows.
//   --dry   : print payloads WITHOUT uploading (no network writes at all).
//
// Manifest shape: { "defaults": {...}, "creatives": [ { ...creative fields,
//   "images": { "square": "/abs/path.png", "vertical": ..., "horizontal": ... } } ] }
// Any field valid on POST /api/creatives may appear on a creative or in defaults
// (creative wins). `images` is stripped and replaced with image_key / image_keys.
//
// THREE-SIZE GATE: a creative missing
// vertical/horizontal is NOT `built`. This tool refuses `built:true` on a partial
// set rather than letting an incomplete creative look finished — square-only ads
// still push and still spend, and Meta just crops the square into Stories/Reels.

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const APP_URL = require("./_app").appUrl();
const SIZES = ["square", "vertical", "horizontal"];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) args[key] = true;
    else { args[key] = next; i++; }
  }
  return args;
}

function die(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// --- app session via Graphed auth cookie (identical seam to stage-launch.js) ---
function graphedLaunchUrl() {
  const json = execFileSync("graphed", ["services", "list", "--format", "json"], { encoding: "utf8" });
  const svc = JSON.parse(json).services.find((s) => s.name === "web");
  if (!svc || !svc.launch_url) throw new Error("could not resolve web service launch_url from `graphed services list`");
  return svc.launch_url;
}

function newSession() {
  const jar = require("./_app").cookieJar("stagecreative");
  execFileSync("curl", ["-sf", "-c", jar, "-L", graphedLaunchUrl(), "-o", "/dev/null"]);
  return jar;
}

function appPost(jar, pathname, body) {
  const out = execFileSync(
    "curl",
    ["-sf", "-b", jar, "-X", "POST", "-H", "Content-Type: application/json",
     "-d", JSON.stringify(body), `${APP_URL}${pathname}`],
    { encoding: "utf8" }
  );
  return JSON.parse(out);
}

function appGet(jar, pathname) {
  const out = execFileSync("curl", ["-sf", "-b", jar, `${APP_URL}${pathname}`], { encoding: "utf8" });
  return JSON.parse(out);
}

function uploadSizes(jar, name, images) {
  const present = SIZES.filter((s) => images[s]);
  const { uploads } = appPost(jar, "/api/creative/upload-url", {
    name,
    sizes: present,
    contentType: "image/png",
  });
  if (!Array.isArray(uploads) || uploads.length !== present.length) {
    throw new Error(`upload-url returned ${uploads ? uploads.length : 0} urls for ${present.length} sizes`);
  }
  const keys = {};
  uploads.forEach((u, i) => {
    const size = present[i]; // server preserves order
    execFileSync("curl", ["-sf", "-X", "PUT", "-H", "Content-Type: image/png",
      "--upload-file", images[size], u.uploadUrl, "-o", "/dev/null"]);
    keys[size] = u.key;
  });
  return keys;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.manifest !== "string") die("--manifest <file.json> is required");
  if (!fs.existsSync(args.manifest)) die(`manifest not found: ${args.manifest}`);

  const manifest = JSON.parse(fs.readFileSync(args.manifest, "utf8"));
  const defaults = manifest.defaults || {};
  const entries = manifest.creatives || [];
  if (!entries.length) die("manifest has no `creatives`");

  // resolve + validate every entry BEFORE uploading anything
  const resolved = entries.map((raw, n) => {
    const c = { ...defaults, ...raw };
    const images = c.images || {};
    delete c.images;
    if (!c.name) die(`creative #${n + 1}: name is required`);

    const abs = {};
    for (const s of SIZES) {
      if (!images[s]) continue;
      const p = path.resolve(images[s]);
      if (!fs.existsSync(p)) die(`${c.name}: ${s} image not found: ${p}`);
      abs[s] = p;
    }
    const present = SIZES.filter((s) => abs[s]);
    if (!present.length) die(`${c.name}: no images (need at least images.square)`);
    if (!abs.square) die(`${c.name}: images.square is required`);

    const missing = SIZES.filter((s) => !present.includes(s));
    if (missing.length && c.built === true) {
      die(`${c.name}: refusing built:true with only ${present.join("+")} — missing ${missing.join("+")}.\n` +
          `  The three-size gate exists because square-only\n` +
          `  creatives still push and still spend; Meta crops the square into Stories/Reels/landscape.\n` +
          `  Make the missing sizes first (then bin/complete-sizes.js), or set built:false so the library badges it "1 of 3 sizes".`);
    }
    if (!c.copy || !c.copy.primaryText) {
      die(`${c.name}: copy.primaryText is required — it's the one field nothing downstream can invent`);
    }
    if (!c.copy.link) {
      die(`${c.name}: copy.link is required. The app would backstop one, but a backstopped\n` +
          `  destination is an unmade decision, not a scored one.`);
    }
    return { c, images: abs, present, missing };
  });

  console.log(`\n▸ ${resolved.length} creative(s) → ${APP_URL}/api/creatives`);
  for (const { c, present, missing } of resolved) {
    console.log(`  ${c.name}`);
    console.log(`    sizes:  ${present.join(", ")}${missing.length ? `   ⚠ missing ${missing.join(", ")} → built:${c.built === true}` : ""}`);
    console.log(`    link:   ${c.copy.link}`);
    console.log(`    status: ${c.status || "stored"}   built: ${Boolean(c.built)}`);
  }

  if (args.dry) {
    console.log("\n-- --dry: payloads only, nothing uploaded or created --\n");
    console.log(JSON.stringify(resolved.map((r) => r.c), null, 2));
    return;
  }

  const jar = newSession();
  const created = [];

  for (const { c, images, present, missing } of resolved) {
    console.log(`\n→ ${c.name}: uploading ${present.length} size(s) …`);
    const keys = uploadSizes(jar, c.name, images);
    for (const s of present) console.log(`    ${s}: ${keys[s]}`);

    const payload = {
      ...c,
      image_key: keys.square,          // square-only rides as the single image at push
      image_keys: keys,                // library reads this to badge "N of 3 sizes"
      meta: {
        ...(c.meta || {}),
        sizes: present,
        missingSizes: missing,
      },
    };

    if (args.print) {
      console.log(JSON.stringify(payload, null, 2));
      continue;
    }

    const { creative } = appPost(jar, "/api/creatives", payload);
    console.log(`  ✓ creative #${creative.id}  status=${creative.status}  built=${creative.built}`);
    created.push(creative);
  }

  if (args.print) {
    console.log("\n-- --print: uploaded, but no rows created --");
    return;
  }

  // read back, so "it worked" means the record actually resolves
  console.log(`\n→ verifying ${created.length} record(s) …`);
  for (const c of created) {
    const back = appGet(jar, `/api/creatives/${c.id}`);
    const keys = back.image_keys || {};
    const have = SIZES.filter((s) => keys[s]);
    console.log(`  #${back.id} ${back.name}: ${have.length}/3 sizes (${have.join(", ") || "none"}), status=${back.status}, built=${back.built}`);
  }

  console.log(`\n  library: ${APP_URL}/#library   (open via the app so the auth gateway sets your session)`);
}

try {
  main();
} catch (err) {
  die(err.message);
}
