"use strict";

// Shared by the bin/ scripts: the URL of your deployed AI Ad Manager web service.
// There is no default: set APP_URL to your own service, e.g.
//   APP_URL=https://svc-xxxxxxxxxxxx.graphed.cloud node bin/stage-launch.js …
// (`graphed services list` shows it).

function appUrl({ optional = false } = {}) {
  const url = String(process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (!url && !optional) {
    console.error(
      "✗ APP_URL is not set. Point it at your AI Ad Manager service, e.g.\n" +
        "    APP_URL=https://svc-xxxxxxxxxxxx.graphed.cloud node bin/<script>.js …\n" +
        "  Find the URL with `graphed services list`."
    );
    process.exit(2);
  }
  return url;
}

// The brand's site from clients/sources.json — the default ad destination.
function brandSite() {
  try {
    return require("../src/sources").brand.site || null;
  } catch {
    return null;
  }
}

// Private scratch folder for one run: mkdtemp (0700, owner only) in the OS temp
// dir, removed when the process exits. Cookie jars hold the Graphed session, so
// they must never sit world-readable in a shared /tmp.
const _tmpDirs = [];
function privateTmpDir(prefix = "ai-ad-manager") {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  fs.chmodSync(dir, 0o700);
  if (!_tmpDirs.length) {
    const clean = () => { for (const d of _tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } } };
    process.on("exit", clean);
    for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { clean(); process.exit(130); });
  }
  _tmpDirs.push(dir);
  return dir;
}

// A cookie-jar path inside a fresh private scratch folder (see privateTmpDir).
function cookieJar(prefix) {
  return require("path").join(privateTmpDir(prefix), "cookies.txt");
}

module.exports = { appUrl, brandSite, privateTmpDir, cookieJar };
