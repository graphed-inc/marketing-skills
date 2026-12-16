#!/usr/bin/env node
"use strict";

// stage-video.js — LOCAL bridge from downloaded video files to a Meta video launch.
//
// Takes the mp4s on this Mac (usually 1x1 + 9x16 + 16x9 of the same cut), works out
// which file is which size and which files belong to the same ad, then for each ad:
//   1. uploads every size to project object storage (`graphed storage upload`,
//      multipart, so 300MB+ 4K masters are fine) plus a poster frame per size
//   2. saves it in the creative library (media_type "video") — the durable log
//   3. pushes it into a pending_approval launch with the copy you pass in
//   4. sends the videos to Meta and waits for processing + Meta's preview check,
//      so approving in the app is instant
// Nothing goes live until a person approves the launch in the app.
//
// Usage:
//   node bin/stage-video.js <file.mp4> [<file.mp4> ...] --copy <copy.json> \
//        [--adset <id>[,<id>...]] [--name <ad-name>] [--print] [--no-wait]
//
//   --copy    JSON copy. Either one object { primaryText, headline, description,
//             link, cta } for every ad, or { "<version>": {...}, ... } keyed by the
//             version key this script prints (one entry per hook/cut). A "name" in an
//             entry sets that ad's name (e.g. "video-demo-15s-a").
//   --adset   the cold ad set(s) that match the video's segment. Every video ALSO goes
//             to ALWAYS_ADSETS (clients/sources.json meta.always_video_ad_sets, e.g. the
//             retargeting sets), so a new video reaches every relevant campaign.
//   --only    send to --adset alone, without ALWAYS_ADSETS
//   --name    ad name (only when the files are a single version)
//   --print   classify + print the plan, upload nothing
//   --no-wait stop after creating the launch (the app can finish the Meta upload)
//   --creative <id>  ADD the files' sizes to an existing library video (e.g. the 9x16
//             arrived after the 1x1 + 16x9 were staged). Every file goes to that creative
//             whatever its name says; its stored copy is reused, its pending launch is
//             rejected, and a new approval with all sizes replaces it (same ad sets
//             unless --adset is given).
//
// File naming: the size comes from the real pixel dimensions (ffprobe). A size
// token in the name (1x1, 9x16, 16x9, 4x5) is cross-checked and the rest of the
// name is the VERSION — different hooks/cuts get different names, and so become
// separate ads. A browser re-download ("name (1).mp4") of the same size is a
// duplicate: the larger file (the original master) is kept.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const APP_URL = require("./_app").appUrl();
const REPO = path.join(__dirname, "..");
const BIN = path.join(os.homedir(), ".local", "bin");
const FFPROBE = fs.existsSync(path.join(BIN, "ffprobe")) ? path.join(BIN, "ffprobe") : "ffprobe";
const FFMPEG = fs.existsSync(path.join(BIN, "ffmpeg")) ? path.join(BIN, "ffmpeg") : "ffmpeg";
const SIZE_LABEL = { square: "1:1", vertical: "9:16", horizontal: "16:9" };
// Ad set ids (strings) every video also goes to. Empty = only --adset.
const ALWAYS_ADSETS = ((require("../src/sources").raw.meta || {}).always_video_ad_sets || []).map(String);
const AD_CAP = 50;          // Meta counts paused ads toward it; archived ones don't
const ARCHIVE_BATCH = 10;   // when a target is full, clear this many (headroom for next time)
const THANKYOU_ACTION = require("../src/sources").META_CONVERSION; // clients/sources.json meta.conversion_action

function parseArgs(argv) {
  const args = { files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) args[key] = true;
      else { args[key] = next; i++; }
    } else args.files.push(a);
  }
  return args;
}

function die(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// --- classify ------------------------------------------------------------------

function probe(file) {
  const out = JSON.parse(execFileSync(FFPROBE, [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height:stream_side_data_list:format=duration,size",
    "-of", "json", file,
  ], { encoding: "utf8" }));
  const s = (out.streams || [])[0] || {};
  const rot = Math.abs(Number(((s.side_data_list || [])[0] || {}).rotation || 0));
  const [w, h] = rot === 90 || rot === 270 ? [s.height, s.width] : [s.width, s.height];
  return { w, h, duration: Number(out.format.duration), bytes: Number(out.format.size) };
}

function sizeFromDims({ w, h }) {
  const r = w / h;
  if (Math.abs(r - 1) < 0.05) return "square";
  // 4:5 (0.8) is a feed size, not a Stories size — it serves the square slots.
  if (r < 1) return r < 0.7 ? "vertical" : "square";
  return "horizontal";
}

const TOKEN_RE = /(^|[_\-\s.])(1x1|9x16|16x9|4x5|1080x1080|1080x1920|1920x1080|square|vertical|horizontal|landscape)(?=[_\-\s.]|$)/i;
const TOKEN_SIZE = { "1x1": "square", "1080x1080": "square", square: "square", "4x5": "square",
  "9x16": "vertical", "1080x1920": "vertical", vertical: "vertical",
  "16x9": "horizontal", "1920x1080": "horizontal", horizontal: "horizontal", landscape: "horizontal" };

function versionOf(file) {
  // Strip the extension, a browser re-download "(1)", and a Frame.io revision suffix
  // ("_V03") — the vertical cut often comes back as "<cut>_V03.mp4" with no size token.
  let base = path.basename(file).replace(/\.[^.]+$/, "").replace(/\s*\(\d+\)$/, "").replace(/[_\-\s]v\d+$/i, "");
  const m = base.match(TOKEN_RE);
  const token = m ? m[2].toLowerCase() : null;
  if (m) base = (base.slice(0, m.index) + m[1] + base.slice(m.index + m[0].length));
  base = base.replace(/^[_\-\s.]+|[_\-\s.]+$/g, "").replace(/[_\-\s.]{2,}/g, "_");
  return { version: base, token };
}

function slug(s) {
  return String(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 60);
}

function plan(files) {
  const groups = {};
  const notes = [];
  for (const file of files) {
    if (!fs.existsSync(file)) die(`not found: ${file}`);
    const info = probe(file);
    const size = sizeFromDims(info);
    const { version, token } = versionOf(file);
    if (token && TOKEN_SIZE[token] !== size) {
      notes.push(`${path.basename(file)}: name says ${token} but it's ${info.w}x${info.h} — using ${SIZE_LABEL[size]}`);
    }
    const g = (groups[version] ||= { version, sizes: {} });
    const prev = g.sizes[size];
    if (prev) {
      const keep = info.bytes > prev.info.bytes ? { file, info } : prev;
      const drop = keep === prev ? file : prev.file;
      notes.push(`duplicate ${SIZE_LABEL[size]} for "${version}": keeping ${path.basename(keep.file)} (${mb(keep.info.bytes)}), skipping ${path.basename(drop)}`);
      g.sizes[size] = keep;
    } else g.sizes[size] = { file, info };
  }
  return { groups: Object.values(groups), notes };
}

function mb(bytes) {
  return `${Math.round(bytes / 1048576)}MB`;
}

// --- copy ------------------------------------------------------------------------

function copyFor(all, version) {
  if (!all) return null;
  if (all.primaryText) return all;
  return all[version] || null;
}

// --- app session via Graphed auth cookie (same as stage-launch.js) -----------------

function graphedLaunchUrl() {
  const json = execFileSync("graphed", ["services", "list", "--format", "json"], { encoding: "utf8", cwd: REPO });
  const svc = JSON.parse(json).services.find((s) => s.name === "web");
  if (!svc || !svc.launch_url) throw new Error("could not resolve web service launch_url from `graphed services list`");
  return svc.launch_url;
}

function newSession() {
  const jar = require("./_app").cookieJar("stagevideo");
  execFileSync("curl", ["-sf", "-c", jar, "-L", graphedLaunchUrl(), "-o", "/dev/null"]);
  return jar;
}

function appCall(jar, method, pathname, body) {
  const out = execFileSync(
    "curl",
    ["-sS", "-b", jar, "-X", method, "-H", "Content-Type: application/json",
     ...(method === "GET" ? [] : ["-d", JSON.stringify(body || {})]), "-w", "\n%{http_code}", `${APP_URL}${pathname}`],
    { encoding: "utf8", maxBuffer: 1 << 24 }
  );
  const i = out.lastIndexOf("\n");
  const code = Number(out.slice(i + 1));
  const json = JSON.parse(out.slice(0, i) || "{}");
  if (code >= 400) throw new Error(`${pathname} → ${code}: ${json.error || out.slice(0, 300)}`);
  return json;
}
const appPost = (jar, pathname, body) => appCall(jar, "POST", pathname, body);
const appGet = (jar, pathname) => appCall(jar, "GET", pathname);

// --- storage -----------------------------------------------------------------------

function storageKey(name, size, ext) {
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `creatives/${token}-${slug(name)}-${size}.${ext}`;
}

// Retried: the storage gateway occasionally drops a TLS connection mid-upload
// ("bad record mac"). Re-PUTting the same key is safe.
function upload(file, key, contentType) {
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync("graphed", ["storage", "upload", file, key, "--content-type", contentType], { cwd: REPO, stdio: ["ignore", "ignore", "pipe"] });
      return key;
    } catch (e) {
      if (attempt >= 3) throw e;
      console.log(`  upload of ${path.basename(key)} failed (attempt ${attempt}), retrying…`);
    }
  }
}

// The storage gateway drops the ETag from UploadPart responses (CLI
// 0.0.24), so every multipart upload fails and only single PUTs ≤64MiB land. A
// file over the cap is re-encoded to Meta's delivery size (1080 on the short side;
// Meta serves nothing larger in feed/Stories/Reels) with the bitrate capped so it
// fits. Masters under the cap upload untouched.
const SINGLE_PUT_MAX = 60 * 1048576;
const TARGET_DIMS = { square: [1080, 1080], vertical: [1080, 1920], horizontal: [1920, 1080] };

function forUpload(file, info, size, outDir) {
  if (info.bytes <= SINGLE_PUT_MAX) return { file, transcoded: false };
  const [w, h] = TARGET_DIMS[size];
  const audioK = 128;
  const videoK = Math.min(12000, Math.floor((SINGLE_PUT_MAX * 8 * 0.92) / 1000 / info.duration) - audioK);
  if (videoK < 2500) throw new Error(`${path.basename(file)} is too long to fit one upload at good quality (${info.duration.toFixed(0)}s)`);
  const out = path.join(outDir, `${size}.mp4`);
  execFileSync(FFMPEG, ["-v", "error", "-y", "-i", file,
    "-vf", `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
    "-c:v", "libx264", "-preset", "slow", "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-crf", "17", "-maxrate", `${videoK}k`, "-bufsize", `${videoK * 2}k`,
    "-c:a", "aac", "-b:a", `${audioK}k`, "-movflags", "+faststart", out]);
  const bytes = fs.statSync(out).size;
  if (bytes > SINGLE_PUT_MAX) throw new Error(`re-encode of ${path.basename(file)} is still ${mb(bytes)}`);
  return { file: out, transcoded: true, bytes };
}

function poster(file, duration, outDir, size) {
  const out = path.join(outDir, `${size}.png`);
  const at = Math.min(1, Math.max(0, duration / 3));
  execFileSync(FFMPEG, ["-v", "error", "-y", "-ss", String(at), "-i", file, "-frames:v", "1",
    "-vf", "scale='min(1080,iw)':-2", out]);
  return out;
}

// --- ad set room -------------------------------------------------------------------
// Meta refuses a new ad once an ad set holds 50 non-archived ads (paused count).
// Archive automatically when that happens — the paused ads with zero
// counted conversions and the lowest CTR (most impressions first on a tie). Active
// ads are never touched; the app's archive endpoint refuses anything not PAUSED.
function warehouse(sql) {
  const out = execFileSync("graphed", ["warehouse", "query", "--format", "json", sql], { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 26 });
  return JSON.parse(out).results || [];
}

// `incoming` = ads this run will still add to the ad set, so a run staging six hooks
// into a set at 49 clears room up front instead of failing at approval.
function makeRoom(jar, adSetId, label, incoming = 1) {
  const { ads } = appGet(jar, `/api/meta/adset/ads?adSetId=${adSetId}`);
  if (ads.length + incoming <= AD_CAP) return [];
  const paused = ads.filter((a) => a.status === "PAUSED");
  if (!paused.length) die(`${label} is at ${ads.length}/${AD_CAP} with no paused ads to archive — make room by hand`);
  const ids = paused.map((a) => `'${a.id}'`).join(",");
  const perf = Object.fromEntries(warehouse(
    `with p as (select toString(ad_id) ad_id, sum(impressions) im, sum(inline_link_clicks) cl from ${require("../src/sources").META}.basic_ad where toString(ad_id) in (${ids}) group by ad_id),
     c as (select toString(ad_id) ad_id, sum(value) cv from ${require("../src/sources").META}.basic_ad_actions where action_type='${THANKYOU_ACTION}' and toString(ad_id) in (${ids}) group by ad_id)
     select p.ad_id ad_id, p.im im, p.cl cl, coalesce(c.cv,0) cv from p left join c on c.ad_id=p.ad_id`
  ).map((r) => [r.ad_id, r]));
  const ranked = paused
    .map((a) => ({ ...a, im: Number((perf[a.id] || {}).im || 0), cl: Number((perf[a.id] || {}).cl || 0), cv: Number((perf[a.id] || {}).cv || 0) }))
    .filter((a) => a.cv === 0)
    .sort((x, y) => (x.im ? x.cl / x.im : 0) - (y.im ? y.cl / y.im : 0) || y.im - x.im);
  const need = Math.max(ads.length + incoming - AD_CAP, Math.min(ARCHIVE_BATCH, ranked.length));
  const pick = ranked.slice(0, need);
  if (ads.length - pick.length + incoming > AD_CAP) die(`${label} is full and doesn't have enough zero-conversion paused ads to archive`);
  let { results } = appPost(jar, "/api/meta/ads/archive", { adIds: pick.map((a) => a.id) });
  const retry = results.filter((r) => !r.ok).map((r) => r.adId);
  if (retry.length) results = results.filter((r) => r.ok).concat(appPost(jar, "/api/meta/ads/archive", { adIds: retry }).results);
  const done = results.filter((r) => r.ok && !r.dryRun);
  console.log(`  ${label} was at ${ads.length}/${AD_CAP} — archived ${done.length} weak paused ads: ${done.map((r) => r.name).join(", ")}`);
  return done;
}

// --- main --------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.files.length) die("pass the video files: node bin/stage-video.js a.mp4 b.mp4 c.mp4 --copy copy.json");
  let { groups, notes } = plan(args.files);
  const appendTo = args.creative ? Number(args.creative) : null;
  if (appendTo) {
    const sizes = {};
    for (const g of groups) {
      for (const [k, v] of Object.entries(g.sizes)) {
        if (sizes[k]) die(`two ${SIZE_LABEL[k]} files for creative #${appendTo}`);
        sizes[k] = v;
      }
    }
    groups = [{ version: `creative #${appendTo}`, sizes }];
  }
  if (args.name && groups.length > 1) die("--name only works when every file is one version; use a keyed --copy instead");

  const allCopyRaw = typeof args.copy === "string" ? JSON.parse(fs.readFileSync(args.copy, "utf8")) : null;
  for (const g of groups) {
    const named = !appendTo && allCopyRaw && !allCopyRaw.primaryText && allCopyRaw[g.version];
    g.name = args.name ? slug(args.name)
      : named && named.name ? slug(named.name)
      : slug(`video-${g.version.replace(/^video[_\-\s]*/i, "")}`);
    console.log(`\n▸ ${g.name}   (version "${g.version}")`);
    for (const k of ["square", "vertical", "horizontal"]) {
      const s = g.sizes[k];
      console.log(`  ${SIZE_LABEL[k].padEnd(5)} ${s ? `${path.basename(s.file)} — ${s.info.w}x${s.info.h}, ${s.info.duration.toFixed(1)}s, ${mb(s.info.bytes)}` : "— missing"}`);
    }
  }
  if (notes.length) console.log(`\nNotes:\n${notes.map((n) => `  • ${n}`).join("\n")}`);
  if (args.print) return;

  const allCopy = typeof args.copy === "string" ? JSON.parse(fs.readFileSync(args.copy, "utf8")) : null;
  for (const g of appendTo ? [] : groups) {
    const copy = copyFor(allCopy, g.version);
    if (!copy || !copy.primaryText) die(`no copy for "${g.version}" — pass --copy with primaryText (keyed by version when there are several)`);
    if (!copy.link) die(`copy for "${g.version}" has no link`);
    g.copy = copy;
  }
  const picked = typeof args.adset === "string" ? args.adset.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const adSets = args.only ? picked : [...new Set([...picked, ...ALWAYS_ADSETS])];

  let jar;
  try {
    jar = newSession();
  } catch (e) {
    die(`could not open an app session (gateway may be down): ${e.message}`);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stagevideo-"));
  const launches = [];
  try {
    for (const g of groups) {
      const sizes = Object.keys(g.sizes);
      console.log(`\n↑ ${g.name}: uploading ${sizes.length} video(s) + posters to object storage…`);
      const videoKeys = {};
      const imageKeys = {};
      const transcoded = [];
      for (const k of sizes) {
        const { file, info } = g.sizes[k];
        const dir = fs.mkdtempSync(path.join(tmp, k + "-"));
        const up = forUpload(file, info, k, dir);
        if (up.transcoded) {
          transcoded.push(k);
          console.log(`  ${SIZE_LABEL[k]}: ${mb(info.bytes)} master → ${mb(up.bytes)} 1080p upload copy`);
        }
        videoKeys[k] = upload(up.file, storageKey(g.name, k, "mp4"), "video/mp4");
        imageKeys[k] = upload(poster(file, info.duration, dir, k), storageKey(g.name, `${k}-poster`, "png"), "image/png");
        console.log(`  ${SIZE_LABEL[k]}: ${videoKeys[k]}`);
      }
      const registry = JSON.parse(fs.readFileSync(path.join(REPO, "clients", "utm_registry.json"), "utf8")).adSets || {};
      let targets = adSets.map((id) => ({ id, name: (registry[id] || {}).name }));
      if (appendTo) {
        const c = appGet(jar, `/api/creatives/${appendTo}`);
        if (c.media_type !== "video") die(`creative #${appendTo} is not a video`);
        const dur = (c.meta || {}).durationS;
        const off = sizes.filter((k) => dur && Math.abs(g.sizes[k].info.duration - dur) > 0.5);
        if (off.length) console.log(`  ⚠ ${off.map((k) => SIZE_LABEL[k]).join(", ")} runs ${g.sizes[off[0]].info.duration.toFixed(1)}s vs ${dur}s on #${appendTo} — check it's the same cut`);
        appCall(jar, "PATCH", `/api/creatives/${appendTo}`, {
          video_keys: { ...(c.video_keys || {}), ...videoKeys },
          image_keys: { ...(c.image_keys || {}), ...imageKeys },
          meta: {
            files: { ...((c.meta || {}).files || {}), ...Object.fromEntries(sizes.map((k) => [k, path.basename(g.sizes[k].file)])) },
            ...(transcoded.length ? { transcodedTo1080: [...new Set([...((c.meta || {}).transcodedTo1080 || []), ...transcoded])] } : {}),
          },
        });
        console.log(`  library: added ${sizes.map((k) => SIZE_LABEL[k]).join(" + ")} to creative #${appendTo}`);
        if (c.launch_id) {
          const { launch: prev } = appGet(jar, `/api/launch/${c.launch_id}`);
          // Keep where the previous launch was going, plus anything new.
          const pt = (prev.package || {}).targets;
          const prevTargets = (pt && pt.length ? pt : [{ adSetId: prev.ad_set_id, adSetName: prev.package.adSetName }])
            .map((t) => ({ id: t.adSetId, name: (registry[t.adSetId] || {}).name || t.adSetName }));
          targets = [...prevTargets, ...targets.filter((t) => !prevTargets.some((p) => p.id === t.id))];
          if (prev.status === "pending_approval") {
            appPost(jar, `/api/launch/${prev.id}/reject`);
            console.log(`  rejected launch #${prev.id} (superseded)`);
          }
        }
        for (const t of targets) makeRoom(jar, t.id, t.name || t.id);
        const pushed = appPost(jar, `/api/creatives/${appendTo}/push`, targets.length ? { adSets: targets } : {});
        console.log(`  launch #${pushed.launch.id} created — pending approval (${pushed.launch.package.adSetName || pushed.launch.ad_set_id})`);
        launches.push({ g, id: pushed.launch.id });
        continue;
      }
      const { creative } = appPost(jar, "/api/creatives", {
        name: g.name,
        source: "agent",
        channel: "meta",
        status: "stored",
        built: true,
        media_type: "video",
        video_keys: videoKeys,
        image_keys: imageKeys,
        image_key: imageKeys.square || imageKeys.vertical || imageKeys.horizontal,
        copy: g.copy,
        meta: {
          version: g.version,
          files: Object.fromEntries(sizes.map((k) => [k, path.basename(g.sizes[k].file)])),
          durationS: Math.round(g.sizes[sizes[0]].info.duration * 10) / 10,
          ...(transcoded.length ? { transcodedTo1080: transcoded } : {}),
        },
      });
      console.log(`  library: creative #${creative.id}`);
      if (!g.roomMade) for (const t of targets) makeRoom(jar, t.id, t.name || t.id, groups.length);
      for (const other of groups) other.roomMade = true;
      const pushed = appPost(jar, `/api/creatives/${creative.id}/push`, targets.length ? { adSets: targets } : {});
      console.log(`  launch #${pushed.launch.id} created — pending approval (${pushed.launch.package.adSetName || pushed.launch.ad_set_id})`);
      launches.push({ g, id: pushed.launch.id });
    }

    if (args["no-wait"]) return;
    // Send to Meta and wait for processing + the preview check, so approval is instant.
    for (const { g, id } of launches) {
      console.log(`\n→ ${g.name}: sending videos to Meta (launch #${id})…`);
      const started = Date.now();
      for (;;) {
        const r = appPost(jar, `/api/launch/${id}/prepare-video`);
        if (r.dryRun) { console.log("  actuator not live — skipped (dry-run)"); break; }
        const line = Object.entries(r.metaVideos).map(([k, v]) => `${SIZE_LABEL[k]} ${v.state}${v.state !== "ready" && v.progress != null ? ` ${v.progress}%` : ""}`).join(" · ");
        console.log(`  ${line}`);
        if (Object.values(r.metaVideos).some((v) => v.state === "error")) {
          console.log("  ✗ Meta failed to process a video — see the launch card");
          break;
        }
        if (r.check) {
          console.log(r.check.ok ? "  ✓ Meta preview check passed" : `  ✗ Meta preview check failed: ${r.check.error}`);
          break;
        }
        if (Date.now() - started > 20 * 60 * 1000) {
          console.log("  still processing after 20 min — approve from the app once it shows ✓ on Meta");
          break;
        }
        await new Promise((res) => setTimeout(res, 15000));
      }
    }
  } finally {
    try { fs.unlinkSync(jar); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\nReview + approve: ${APP_URL}/#approvals  (launch ${launches.map((l) => "#" + l.id).join(", ")})`);
}

main().catch((e) => die(e.message));
