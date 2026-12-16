"use strict";

// safe_fetch.js — the ONE way this server fetches a URL a caller supplied.
//
// A plain fetch(url) on a user-supplied URL lets anyone who can reach the API
// make the server call its own network: the cloud metadata service
// (169.254.169.254), localhost admin ports, other pods. This helper refuses that:
//
//   - http(s) only, ports 80/443 only, no user:password@ in the URL;
//   - hostnames like localhost, *.local, *.internal and single-label names are refused;
//   - the name is resolved here and EVERY address is checked against private,
//     loopback, link-local, CGNAT, ULA, multicast, documentation and metadata
//     ranges. The connection is pinned to the address that was checked (the
//     socket's `lookup` is ours), so a DNS answer can't change between check and
//     connect;
//   - redirects are followed by hand (max 3), each hop checked again;
//   - the body is capped while it streams (default 15 MB), with a timeout.

const dns = require("dns");
const net = require("net");
const http = require("http");
const https = require("https");

const DEFAULT_MAX_BYTES = 15 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_REDIRECTS = 3;

class SafeFetchError extends Error {
  constructor(message, code = "refused") {
    super(message);
    this.name = "SafeFetchError";
    this.code = code;
  }
}

// --- address classification ------------------------------------------------

function ipv4ToInt(ip) {
  const p = ip.split(".").map(Number);
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

// [base, prefix length] — every range a server-side fetch must never reach.
const BLOCKED_V4 = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata (169.254.169.254)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
].map(([base, bits]) => [ipv4ToInt(base), bits]);

function isBlockedIPv4(ip) {
  const n = ipv4ToInt(ip);
  return BLOCKED_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((n & mask) >>> 0) === ((base & mask) >>> 0);
  });
}

// IPv6 → 8 16-bit groups (handles "::" and an embedded dotted IPv4 tail).
function ipv6Groups(ip) {
  let s = ip.toLowerCase().split("%")[0];
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const n = ipv4ToInt(v4[1]);
    s = s.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : null;
  const groups = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  if (groups.length !== 8) return null;
  return groups.map((g) => parseInt(g || "0", 16));
}

function groupsToV4(hi, lo) {
  return `${hi >>> 8}.${hi & 0xff}.${lo >>> 8}.${lo & 0xff}`;
}

function isBlockedIPv6(ip) {
  const g = ipv6Groups(ip);
  if (!g || g.some((x) => Number.isNaN(x))) return true; // unparseable → refuse
  const zeroHead = (n) => g.slice(0, n).every((x) => x === 0);
  if (zeroHead(8)) return true; // ::
  if (zeroHead(7) && g[7] === 1) return true; // ::1
  if (zeroHead(5) && g[5] === 0xffff) return isBlockedIPv4(groupsToV4(g[6], g[7])); // ::ffff:a.b.c.d
  if (zeroHead(6)) return true; // ::a.b.c.d (deprecated IPv4-compatible)
  if (g[0] === 0x64 && g[1] === 0xff9b) return isBlockedIPv4(groupsToV4(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return isBlockedIPv4(groupsToV4(g[1], g[2])); // 6to4
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2001 && g[1] < 0x0200) return true; // 2001::/23 IETF special (Teredo, ORCHID, …)
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA (incl. fd00:ec2::254 metadata)
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

// True when a server must never connect to this address.
function isBlockedAddress(ip) {
  const v = net.isIP(String(ip || "").replace(/^\[|\]$/g, ""));
  if (v === 4) return isBlockedIPv4(ip);
  if (v === 6) return isBlockedIPv6(ip);
  return true; // not an IP at all → refuse
}

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".lan", ".intranet", ".corp"];

// Hostname-only check (no DNS). Returns a reason string, or null when the name may be resolved.
function hostnameProblem(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!h) return "no host";
  const bare = h.replace(/^\[|\]$/g, "");
  if (net.isIP(bare)) return isBlockedAddress(bare) ? `address ${bare} is private or reserved` : null;
  if (h === "localhost" || BLOCKED_SUFFIXES.some((s) => h.endsWith(s))) return `host ${h} is internal`;
  if (!h.includes(".")) return `single-label host ${h} is not allowed`;
  if (!/^[a-z0-9.-]+$/.test(h)) return `host ${h} has invalid characters`;
  return null;
}

// URL-level check (no DNS). Returns { url } or throws SafeFetchError.
function checkUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || "").trim());
  } catch {
    throw new SafeFetchError("not a valid URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new SafeFetchError("only http(s) URLs are allowed");
  if (u.username || u.password) throw new SafeFetchError("URLs with credentials are not allowed");
  if (u.port && u.port !== "80" && u.port !== "443") throw new SafeFetchError("only ports 80 and 443 are allowed");
  const problem = hostnameProblem(u.hostname);
  if (problem) throw new SafeFetchError(problem);
  return u;
}

// dns.lookup replacement for the socket: resolve all addresses, refuse if ANY is
// blocked (a name that also points inside is not trusted), connect to the first.
function safeLookup(hostname, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return callback(err);
    if (!addrs || !addrs.length) return callback(new SafeFetchError(`${hostname} did not resolve`));
    const bad = addrs.find((a) => isBlockedAddress(a.address));
    if (bad) return callback(new SafeFetchError(`${hostname} resolves to a private or reserved address (${bad.address})`));
    if (options && options.all) return callback(null, addrs);
    return callback(null, addrs[0].address, addrs[0].family);
  });
}

// One request, no redirect following. Resolves { status, headers, body|null, location }.
function requestOnce(u, { maxBytes, timeoutMs, headers, readBody }) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(u, {
      method: "GET",
      headers: { "User-Agent": "ai-ad-manager/1 (+safe_fetch)", Accept: "*/*", ...(headers || {}) },
      lookup: safeLookup,
      timeout: timeoutMs,
      agent: false,
    });
    const timer = setTimeout(() => req.destroy(new SafeFetchError("request timed out", "timeout")), timeoutMs);
    req.on("timeout", () => req.destroy(new SafeFetchError("request timed out", "timeout")));
    req.on("error", (e) => { clearTimeout(timer); reject(e); });
    req.on("response", (res) => {
      const status = res.statusCode || 0;
      const location = res.headers.location || null;
      if ((status >= 300 && status < 400 && location) || !readBody) {
        res.resume();
        clearTimeout(timer);
        return resolve({ status, headers: res.headers, body: null, location });
      }
      const declared = Number(res.headers["content-length"]);
      if (Number.isFinite(declared) && declared > maxBytes) {
        clearTimeout(timer);
        res.destroy();
        return reject(new SafeFetchError(`response is ${declared} bytes, over the ${maxBytes}-byte cap`, "too_large"));
      }
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size > maxBytes) {
          res.destroy(new SafeFetchError(`response over the ${maxBytes}-byte cap`, "too_large"));
          return;
        }
        chunks.push(c);
      });
      res.on("error", (e) => { clearTimeout(timer); reject(e); });
      res.on("end", () => {
        clearTimeout(timer);
        resolve({ status, headers: res.headers, body: Buffer.concat(chunks), location: null });
      });
    });
    req.end();
  });
}

// GET a caller-supplied URL safely. Returns { url, status, ok, headers, contentType, body }.
// Options: maxBytes, timeoutMs, maxRedirects, headers, readBody (false = status only).
async function safeFetch(raw, opts = {}) {
  const maxBytes = opts.maxBytes || DEFAULT_MAX_BYTES;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const readBody = opts.readBody !== false;
  let u = checkUrl(raw);
  for (let hop = 0; ; hop++) {
    const r = await requestOnce(u, { maxBytes, timeoutMs, headers: opts.headers, readBody });
    if (r.status >= 300 && r.status < 400 && r.location) {
      if (hop >= maxRedirects) throw new SafeFetchError(`more than ${maxRedirects} redirects`);
      let next;
      try {
        next = new URL(r.location, u);
      } catch {
        throw new SafeFetchError("bad redirect location");
      }
      u = checkUrl(next.href);
      continue;
    }
    const contentType = String(r.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    return { url: u.href, status: r.status, ok: r.status >= 200 && r.status < 300, headers: r.headers, contentType, body: r.body };
  }
}

// GET an image: safeFetch + a 2xx + an image/* content type, or it throws.
async function safeFetchImage(raw, opts = {}) {
  const r = await safeFetch(raw, { ...opts, headers: { Accept: "image/*", ...(opts.headers || {}) } });
  if (!r.ok) throw new SafeFetchError(`fetch returned HTTP ${r.status}`, "http");
  if (!/^image\/[a-z0-9.+-]+$/.test(r.contentType)) {
    throw new SafeFetchError(`not an image (content-type ${r.contentType || "missing"})`, "type");
  }
  return r;
}

module.exports = {
  safeFetch,
  safeFetchImage,
  SafeFetchError,
  // exported for tests
  checkUrl,
  hostnameProblem,
  isBlockedAddress,
};
