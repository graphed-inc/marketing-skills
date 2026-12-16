import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP, type LookupFunction } from "node:net";

// Fetching a URL that came from data (an account's domain, a link found on a page) is a server-side request
// forgery risk: the domain can point at the platform's internal network or the cloud metadata service. Every such
// fetch goes through safeFetchText():
//   - https only, port 443 only, no credentials in the URL, no internal-looking names (localhost, .local, .internal);
//   - the host is resolved once and EVERY address must be public (no private, loopback, link-local, CGNAT,
//     unique-local, multicast or reserved ranges, IPv4-mapped IPv6 included);
//   - the connection is pinned to the address that was checked (the socket's lookup returns it), so a DNS answer
//     that changes between the check and the connect (DNS rebinding) cannot reach an internal address. TLS still
//     verifies the certificate against the hostname;
//   - redirects are followed by hand, at most MAX_REDIRECTS, and each hop is checked the same way;
//   - the body is read up to maxBytes while streaming, then the connection is dropped.

export const MAX_REDIRECTS = 3;
export const DEFAULT_MAX_BYTES = 1_000_000;

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], //        "this" network
  ["10.0.0.0", 8], //       private
  ["100.64.0.0", 10], //    carrier-grade NAT
  ["127.0.0.0", 8], //      loopback
  ["169.254.0.0", 16], //   link-local (cloud metadata lives here)
  ["172.16.0.0", 12], //    private
  ["192.0.0.0", 24], //     IETF protocol assignments
  ["192.0.2.0", 24], //     documentation
  ["192.88.99.0", 24], //   6to4 relay
  ["192.168.0.0", 16], //   private
  ["198.18.0.0", 15], //    benchmarking
  ["198.51.100.0", 24], //  documentation
  ["203.0.113.0", 24], //   documentation
  ["224.0.0.0", 4], //      multicast
  ["240.0.0.0", 4], //      reserved + broadcast
];

function v4Blocked(ip: string): boolean {
  const n = v4ToInt(ip);
  return V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) >>> 0 === (v4ToInt(base) & mask) >>> 0;
  });
}

/** Expands an IPv6 address to 8 groups of 16 bits (embedded IPv4 tails included); null when malformed. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, "");
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    if (isIP(tail[1]) !== 4) return null;
    const n = v4ToInt(tail[1]);
    s = s.slice(0, -tail[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const parts = [...head, ...Array(fill).fill("0"), ...rest];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

/**
 * True when an IP literal must never be fetched: anything that is not a plain public unicast address.
 * Malformed input counts as blocked.
 */
export function isBlockedIp(ip: string): boolean {
  const kind = isIP(ip.replace(/%.*$/, ""));
  if (kind === 4) return v4Blocked(ip);
  if (kind !== 6) return true;
  const g = v6Groups(ip);
  if (!g) return true;
  const allZeroUpTo = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (allZeroUpTo(7) && (g[7] === 0 || g[7] === 1)) return true; //                  :: and ::1
  const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  if (allZeroUpTo(5) && g[5] === 0xffff) return v4Blocked(v4); //                     ::ffff:a.b.c.d (IPv4-mapped)
  if (allZeroUpTo(6)) return true; //                                                 ::a.b.c.d (deprecated IPv4-compatible)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Blocked(v4); // 64:ff9b::/96 NAT64
  if (g[0] === 0x2002) return v4Blocked(`${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`); // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true; //                                     fc00::/7 unique-local
  if ((g[0] & 0xffc0) === 0xfe80) return true; //                                     fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; //                                     fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true; //                                     ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; //                             2001:db8::/32 documentation
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; //     100::/64 discard
  if ((g[0] & 0xe000) !== 0x2000) return true; //                                     only 2000::/3 is global unicast
  return false;
}

/** Host names that point inside a network by convention. */
export function isInternalHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!h || h === "localhost") return true;
  if (!h.includes(".")) return true; // single-label names resolve through search domains
  return /\.(local|internal|localhost|localdomain|lan|home|corp|intranet|home\.arpa)$/.test(h);
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/** Checks a URL before any DNS: https, port 443, no credentials, not an internal name, not a blocked IP literal. */
export function checkFetchUrl(raw: string | URL): UrlCheck {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    return { ok: false, reason: "not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "only https is allowed" };
  if (url.port && url.port !== "443") return { ok: false, reason: "only port 443 is allowed" };
  if (url.username || url.password) return { ok: false, reason: "credentials in the URL are not allowed" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (isBlockedIp(host)) return { ok: false, reason: "address is not public" };
  } else if (isInternalHostname(host)) {
    return { ok: false, reason: "internal host name" };
  }
  return { ok: true, url };
}

/** Resolves every address of a host and returns one to connect to, or throws when any address is not public. */
export async function resolvePublic(host: string): Promise<{ address: string; family: 4 | 6 }> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    if (isBlockedIp(bare)) throw new SafeFetchError("address is not public");
    return { address: bare, family: isIP(bare) as 4 | 6 };
  }
  const all = await lookup(bare, { all: true, verbatim: true });
  if (!all.length) throw new SafeFetchError("host did not resolve");
  const bad = all.find((a) => isBlockedIp(a.address));
  if (bad) throw new SafeFetchError("host resolves to a non-public address");
  return { address: all[0].address, family: all[0].family as 4 | 6 };
}

export class SafeFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SafeFetchError";
  }
}

export interface SafeFetchResult {
  status: number;
  url: string; //        final URL after redirects
  text: string; //       body, cut at maxBytes
  truncated: boolean;
  contentType: string | null;
}

interface Hop {
  status: number;
  location: string | null;
  contentType: string | null;
  body: string;
  truncated: boolean;
}

function oneRequest(url: URL, pinned: { address: string; family: 4 | 6 }, opts: { timeoutMs: number; maxBytes: number; headers: Record<string, string> }): Promise<Hop> {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const req = request(
      {
        protocol: "https:",
        host,
        servername: isIP(host) ? undefined : host,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { "accept-encoding": "identity", ...opts.headers },
        timeout: opts.timeoutMs,
        // Pin the socket to the address that passed the check (no second DNS answer is used).
        lookup: ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          o?.all ? cb(null, [{ address: pinned.address, family: pinned.family }]) : cb(null, pinned.address, pinned.family)) as unknown as LookupFunction,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : null;
        const contentType = typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : null;
        if (status >= 300 && status < 400 && location) {
          res.resume();
          resolve({ status, location, contentType, body: "", truncated: false });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on("data", (c: Buffer) => {
          if (truncated) return;
          const room = opts.maxBytes - size;
          if (c.length >= room) {
            chunks.push(c.subarray(0, room));
            size += room;
            truncated = true;
            resolve({ status, location: null, contentType, body: Buffer.concat(chunks).toString("utf8"), truncated });
            req.destroy();
            return;
          }
          chunks.push(c);
          size += c.length;
        });
        res.on("end", () => resolve({ status, location: null, contentType, body: Buffer.concat(chunks).toString("utf8"), truncated }));
        res.on("error", (e) => (truncated ? undefined : reject(e)));
      },
    );
    req.on("timeout", () => req.destroy(new SafeFetchError("timed out")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * GET a data-derived https URL safely (see the header comment). Throws SafeFetchError when the URL or any hop is
 * refused; network errors are passed through.
 */
export async function safeFetchText(
  raw: string,
  opts: { timeoutMs?: number; maxBytes?: number; headers?: Record<string, string>; maxRedirects?: number } = {},
): Promise<SafeFetchResult> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = Math.min(opts.maxRedirects ?? MAX_REDIRECTS, MAX_REDIRECTS);
  const deadline = Date.now() + timeoutMs;
  let current = raw;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = checkFetchUrl(current);
    if (!check.ok) throw new SafeFetchError(check.reason);
    const left = deadline - Date.now();
    if (left <= 0) throw new SafeFetchError("timed out");
    const pinned = await resolvePublic(check.url.hostname);
    const r = await oneRequest(check.url, pinned, { timeoutMs: left, maxBytes, headers: opts.headers ?? {} });
    if (r.location) {
      current = new URL(r.location, check.url).toString();
      continue;
    }
    return { status: r.status, url: check.url.toString(), text: r.body, truncated: r.truncated, contentType: r.contentType };
  }
  throw new SafeFetchError(`more than ${maxRedirects} redirects`);
}
