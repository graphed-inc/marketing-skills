"use strict";

const sharp = require("sharp");

// editor.js — in-app light edits for library creatives.
//
// Every generated creative is ONE responsive HTML file: media
// queries on the viewport's aspect ratio pick the square / vertical / landscape
// layout, and some files run a script that builds part of the art at load (maps,
// charts, paper piles). So the SOURCE HTML is the creative, and the three PNGs are
// renders of it. Editing the source and re-rendering keeps all three sizes in step,
// which pixel-editing three separate images never could.
//
// The source lives in object storage under meta.source_key (attached at ingest by
// the creative generator, or backfilled from the run folder). Never store a serialized live
// DOM as the source: the scripts would run a second time on their own output.
//
// Two engines, both server-side:
//   - Claude (Graphed Tools OpenRouter, GRAPHED_TOKEN, no API key) turns a plain-
//     English instruction into exact find/replace edits on the source.
//   - Playwright Chromium renders the source at the 3 Meta sizes, @2x then
//     downscaled.
//
// The source HTML is untrusted input (an agent or a person wrote it). The
// renderer therefore runs with no network: every request is aborted except
// data:/blob:/about:blank and the web-font hosts in RENDER_ALLOWED_HOSTS
// (Google Fonts by default; extra https hosts via EDITOR_ALLOWED_HOSTS, comma
// separated). WebSockets and service workers are blocked too. Chromium keeps its
// own sandbox when the container allows it (see browser()).

const storage = require("./storage");

const SIZES = {
  square: { w: 1080, h: 1080 },
  vertical: { w: 1080, h: 1920 },
  horizontal: { w: 1200, h: 628 },
};

const EDIT_MODEL = process.env.EDITOR_MODEL || "anthropic/claude-opus-5.5";

// --- Source HTML ---------------------------------------------------------------

// The storage gateway sits behind Cloudflare, which injects its analytics beacon
// into anything served as text/html. Sources are now stored as
// octet-stream so it can't, and anything already injected is stripped on read —
// otherwise each save would bake the beacon into the ad.
function stripInjected(html) {
  return html.replace(/<script\b[^>]*cloudflareinsights[^>]*>\s*<\/script>/gi, "");
}

async function getSource(c) {
  const key = (c.meta || {}).source_key;
  if (!key) return null;
  const buf = await storage.getObjectBuffer(key);
  return stripInjected(buf.toString("utf8"));
}

async function putSource(c, html) {
  if (!/<html[\s>]/i.test(html) || !/class=["'][^"']*\bad\b/.test(html)) {
    // Not fatal for ads that don't use .ad — render falls back to the viewport —
    // but a non-HTML payload is a caller bug.
    if (!/<html[\s>]/i.test(html)) throw new Error("source must be a full HTML document");
  }
  const key = storage.keyFor({ prefix: "creatives", name: c.name, size: "source", ext: "html" });
  await storage.putObject(key, Buffer.from(stripInjected(html), "utf8"), "application/octet-stream");
  return key;
}

// --- Rendering -------------------------------------------------------------------

const RENDER_ALLOWED_HOSTS = new Set([
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  ...String(process.env.EDITOR_ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
]);

// True when the renderer may load this URL. Everything else is aborted.
function renderRequestAllowed(url) {
  const u = String(url || "");
  if (u.startsWith("data:") || u.startsWith("blob:") || u === "about:blank" || u.startsWith("about:srcdoc")) return true;
  try {
    const p = new URL(u);
    return p.protocol === "https:" && (p.port === "" || p.port === "443") && RENDER_ALLOWED_HOSTS.has(p.hostname.toLowerCase());
  } catch {
    return false;
  }
}

const CHROMIUM_ARGS = [
  "--disable-dev-shm-usage", "--disable-gpu", "--disable-extensions", "--mute-audio",
  "--disable-background-networking", "--disable-sync", "--no-first-run",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
];

let _browser = null;
let _idle = null;
let _sandboxed = null; // null = not tried yet; false = this container can't sandbox
async function browser() {
  clearTimeout(_idle);
  // Close Chromium after 5 idle minutes; the service is otherwise tiny.
  _idle = setTimeout(() => { if (_browser) _browser.close().catch(() => {}); _browser = null; }, 5 * 60 * 1000);
  if (_browser && _browser.isConnected()) return _browser;
  const { chromium } = require("playwright");
  // Chromium's own sandbox first. It needs user namespaces, which many container
  // runtimes block; then fall back to --no-sandbox (the process still runs as the
  // non-root `node` user and every network request is filtered, see renderOnce).
  // EDITOR_CHROMIUM_SANDBOX=off skips the first attempt.
  if (_sandboxed !== false && process.env.EDITOR_CHROMIUM_SANDBOX !== "off") {
    try {
      _browser = await chromium.launch({ chromiumSandbox: true, args: CHROMIUM_ARGS });
      _sandboxed = true;
      return _browser;
    } catch (e) {
      _sandboxed = false;
      console.warn(`[editor] Chromium sandbox unavailable here (${String(e.message).split("\n")[0]}); rendering with --no-sandbox`);
    }
  }
  _browser = await chromium.launch({ chromiumSandbox: false, args: ["--no-sandbox", ...CHROMIUM_ARGS] });
  return _browser;
}

// After a renderer crash ("Target crashed" — out of memory on the small cloud box)
// throw the browser away so the retry starts from a clean process.
async function resetBrowser() {
  const b = _browser;
  _browser = null;
  if (b) await b.close().catch(() => {});
}
const isCrash = (e) => /Target crashed|Target closed|has been closed|browser has disconnected|Page crashed/i.test(String(e && e.message));

// One size → exact-pixel PNG Buffer. Screenshot at 2x, then downscale with sharp
// in Node (supersampled text/edges). The downscale used to run in an in-page
// canvas, which pushed a 2160x3840 PNG back into Chromium as base64 and crashed
// the renderer on a small cloud box.
// If the 2x pass still crashes, retry once at 1x on a fresh browser.
async function renderSize(html, dims) {
  try {
    return await renderOnce(html, dims, 2);
  } catch (e) {
    if (!isCrash(e)) throw e;
    console.warn(`render ${dims.w}x${dims.h} @2x crashed, retrying @1x:`, e.message);
    await resetBrowser();
    return await renderOnce(html, dims, 1);
  }
}

async function renderOnce(html, { w, h }, scale) {
  const b = await browser();
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, serviceWorkers: "block", acceptDownloads: false });
  try {
    // No network for the ad's HTML except data:/blob: and the font hosts.
    await ctx.route("**/*", (route) => (renderRequestAllowed(route.request().url()) ? route.continue() : route.abort("blockedbyclient")));
    if (typeof ctx.routeWebSocket === "function") await ctx.routeWebSocket(/.*/, (ws) => ws.close());
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.setContent(html, { waitUntil: "load", timeout: 45000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(900);
    const ad = await page.$(".ad");
    const big = ad ? await ad.screenshot({ type: "png" }) : await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: w, height: h } });
    await ctx.close().catch(() => {});
    const png = await sharp(big).resize(w, h, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
    return { png, errors };
  } finally {
    await ctx.close().catch(() => {});
  }
}

async function renderAll(html) {
  const out = {};
  // Sequential: three 2x pages at once is a needless memory spike for a tiny box.
  for (const [size, dims] of Object.entries(SIZES)) out[size] = await renderSize(html, dims);
  return out;
}

// --- Claude edit -----------------------------------------------------------------

const SYSTEM = `You make light edits to a ${require("./sources").brand.name} paid-social ad. The ad is ONE HTML file that renders at three sizes: square 1080x1080, vertical 1080x1920 and landscape 1200x628. CSS media queries on aspect ratio (and sometimes a script) choose each layout, so an edit must hold up in all three.

You receive the HTML source, the ad copy that runs beside the image on Meta, screenshots of the render, and the marketer's instruction and/or comments pinned on specific spots of the ad. Make exactly what they asked and nothing more. Preserve the design system, fonts, palette, logo and anything they did not mention. If a text change makes a line longer, check the per-size font variables still fit and adjust only if needed.

Brand rules: ${require("./sources").brand.editor_rules || "Keep claims as specific as they already are; do not add new statistics."}

Reply with ONLY a JSON object, no prose and no code fence:
{"summary": "<one short sentence on what you changed>",
 "edits": [{"find": "<exact substring of the current HTML, long enough to be unique>", "replace": "<new text>"}],
 "copy": {<only the copy fields the instruction asks to change: primaryText, headline, description, cta, link>}}
"edits" may be empty when only copy changes. Each "find" must match the HTML exactly, character for character, including entities like &nbsp;.`;

async function openRouter() {
  const { Graphed } = await import("@graphed-inc/sdk");
  const g = new Graphed();
  if (!g.isConfigured()) throw new Error("GRAPHED_TOKEN missing — Claude edits run only in the hosted service or `graphed dev run`");
  return { url: g.openRouter.baseUrl() + "/chat/completions", token: g.token };
}

function parseReply(text) {
  const s = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Claude did not return JSON");
  return JSON.parse(s.slice(start, end + 1));
}

function applyEdits(html, edits) {
  let out = html;
  const missed = [];
  for (const e of edits || []) {
    if (!e || typeof e.find !== "string" || !e.find) continue;
    const i = out.indexOf(e.find);
    if (i < 0) { missed.push(e.find); continue; }
    out = out.slice(0, i) + String(e.replace ?? "") + out.slice(i + e.find.length);
  }
  return { html: out, missed };
}

const COPY_FIELDS = ["primaryText", "headline", "description", "cta", "link"];

// Pinned comments → numbered instruction lines. Each pin carries where it was
// dropped (size + ad px) and what was under it, so "make this bigger" resolves.
function commentsText(comments) {
  return comments.map((c) => {
    const t = c.target || {};
    const on = t.text ? ` on <${t.tag || "?"}${t.cls ? ` class="${t.cls}"` : ""}> "${String(t.text).slice(0, 120)}"` : t.tag ? ` on <${t.tag}${t.cls ? ` class="${t.cls}"` : ""}>` : "";
    return `${c.n}. [pinned on the ${c.size} size at x=${Math.round(c.x)}, y=${Math.round(c.y)}px${on}] ${c.comment}`;
  }).join("\n");
}

// Numbered pin markers drawn over a render, so Claude sees exactly where each
// comment points. Only ever used for the screenshot, never written to the source.
function withPins(html, pins) {
  const dots = pins.map((p) =>
    `<div style="position:fixed;left:${p.x - 22}px;top:${p.y - 22}px;width:44px;height:44px;border-radius:50%;background:#E5484D;color:#fff;font:700 24px/44px sans-serif;text-align:center;border:3px solid #fff;box-shadow:0 2px 8px #0008;z-index:2147483647">${Number(p.n)}</div>`
  ).join("");
  return html.includes("</body>") ? html.replace("</body>", dots + "</body>") : html + dots;
}

async function aiEdit({ html, copy, instruction, comments, screenshots }) {
  const { url, token } = await openRouter();
  const parts = [];
  if (instruction) parts.push(`INSTRUCTION:\n${instruction}`);
  if (comments && comments.length) {
    parts.push(`COMMENTS PINNED ON THE AD (the red numbered pins in the screenshots):\n${commentsText(comments)}\n` +
      `Apply every comment. The HTML is shared by all three sizes, so make each change hold in square, vertical and landscape, not just the size it was pinned on.`);
  }
  const user = [
    { type: "text", text: `${parts.join("\n\n")}\n\nCURRENT AD COPY (JSON):\n${JSON.stringify(copy || {}, null, 1)}\n\nCURRENT HTML:\n${html}` },
  ];
  for (const s of screenshots || []) {
    user.push({ type: "text", text: `Screenshot: ${s.label}` });
    user.push({ type: "image_url", image_url: { url: "data:image/png;base64," + s.png.toString("base64") } });
  }
  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: user }];

  // One retry when an edit's `find` doesn't match — tell Claude which ones missed.
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: EDIT_MODEL, max_tokens: 8000, messages }),
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`Claude call failed (${r.status}): ${JSON.stringify(body).slice(0, 300)}`);
    const text = body && body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content;
    const reply = parseReply(text);
    const applied = applyEdits(html, reply.edits);
    if (!applied.missed.length) {
      const copyPatch = {};
      for (const k of COPY_FIELDS) if (reply.copy && typeof reply.copy[k] === "string") copyPatch[k] = reply.copy[k];
      return { html: applied.html, copy: copyPatch, summary: String(reply.summary || "Done."), changed: applied.html !== html };
    }
    messages.push({ role: "assistant", content: text });
    messages.push({ role: "user", content: `These "find" strings are not in the HTML exactly as written:\n${applied.missed.map((m) => "- " + JSON.stringify(m.slice(0, 200))).join("\n")}\nReturn the full JSON again with every "find" copied exactly from the current HTML.` });
  }
  throw new Error("Claude's edit didn't match the ad source after a retry — try rewording the instruction");
}

// --- Image edit (older creatives with no source HTML) ------------------------------
// Nano Banana Pro via Graphed Tools: it keeps the rest of the image intact and
// rewrites only what's asked (about 75 s and ~10 credits per image).
// Each size is edited separately, so the three can drift in small ways. That's
// why the source-HTML path is preferred whenever a creative has one.

const IMAGE_MODEL = process.env.EDITOR_IMAGE_MODEL || "kie:nano-banana-pro";

// Scale + center-crop a PNG/JPEG Buffer to exactly w×h (model output is 1K/2K
// squares or near-ratios; Meta wants exact pixels).
async function fitImage(buf, { w, h }) {
  return sharp(buf).resize(w, h, { fit: "cover", position: "centre", kernel: "lanczos3" }).png().toBuffer();
}

async function imageEdit({ imageUrl, instruction, size }) {
  const { Graphed } = await import("@graphed-inc/sdk");
  const g = new Graphed();
  if (!g.isConfigured()) throw new Error("GRAPHED_TOKEN missing — image edits run only in the hosted service or `graphed dev run`");
  const prompt =
    `${instruction}\n\nThis is a finished paid-social ad. Change ONLY what is asked. Keep every other element — ` +
    `layout, fonts, colors, logo, spacing and all other text — exactly as it is.` +
    (require("./sources").brand.editor_rules ? ` Brand rules: ${require("./sources").brand.editor_rules}` : "");
  const out = await g.tools.run(
    IMAGE_MODEL,
    { prompt, image_input: [imageUrl], aspect_ratio: "auto", resolution: "2K", output_format: "png" },
    { timeoutSeconds: 420 }
  );
  const url = out && Array.isArray(out.resultUrls) && out.resultUrls[0];
  if (!url) throw new Error("image model returned no image: " + JSON.stringify(out).slice(0, 200));
  const r = await fetch(url);
  if (!r.ok) throw new Error(`couldn't download the edited image (${r.status})`);
  return fitImage(Buffer.from(await r.arrayBuffer()), SIZES[size]);
}

module.exports = { renderRequestAllowed, SIZES, getSource, putSource, renderSize, renderAll, aiEdit, applyEdits, imageEdit, fitImage, withPins, commentsText };
