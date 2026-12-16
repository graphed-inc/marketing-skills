// Value normalization shared by the importer and the enrichment parsers.

/** Hosting platforms whose subdomains are distinct shops — never collapse them. */
const HOSTED_STORE_SUFFIXES = [
  "myshopify.com",
  "mybigcommerce.com",
  "squarespace.com",
  "wixsite.com",
  "square.site",
  "ecwid.com",
  "company.site",
  "etsy.com",
  "storenvy.com",
  "bigcartel.com",
];

export type DomainResult =
  | { ok: true; domain: string; hosted: boolean }
  | { ok: false; reason: "missing_domain" | "invalid_domain"; raw: string };

/**
 * Lowercase host only: strips protocol, credentials, port, path, query, fragment,
 * trailing dot and an ordinary leading "www." (www, www2, www3). Keeps every
 * other subdomain — shop.brand.com and brand.com stay distinct accounts.
 */
export function normalizeDomain(raw: string | null | undefined): DomainResult {
  const input = (raw ?? "").trim();
  if (!input) return { ok: false, reason: "missing_domain", raw: "" };
  let host = input.toLowerCase();
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, ""); // protocol
  host = host.replace(/^[^/@]*@/, ""); //               credentials
  host = host.split(/[/?#]/)[0]; //                     path/query/fragment
  host = host.replace(/:\d+$/, ""); //                  port
  host = host.replace(/\.+$/, ""); //                   trailing dot(s)
  host = host.replace(/^www\d?\./, ""); //              ordinary www
  if (
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host) ||
    !/\.[a-z]{2,}$|\.xn--[a-z0-9-]+$/.test(host)
  ) {
    return { ok: false, reason: "invalid_domain", raw: input };
  }
  const hosted = HOSTED_STORE_SUFFIXES.some((s) => host.endsWith(`.${s}`));
  return { ok: true, domain: host, hosted };
}

const TRUE_WORDS = new Set(["true", "yes", "y", "1", "t", "✓", "✔", "x", "checked"]);
const FALSE_WORDS = new Set(["false", "no", "n", "0", "f", "unchecked"]);

export function parseBool(raw: string): boolean | undefined {
  const v = raw.trim().toLowerCase();
  if (TRUE_WORDS.has(v)) return true;
  if (FALSE_WORDS.has(v)) return false;
  return undefined;
}

export function parseNumber(raw: string): number | undefined {
  const cleaned = raw.replace(/[$,\s]|usd/gi, "");
  if (!cleaned) return undefined;
  const m = /^(-?\d+(?:\.\d+)?)([kmb])?$/i.exec(cleaned);
  if (!m) return undefined;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? "").toLowerCase() as "k" | "m" | "b"] ?? 1;
  return Number(m[1]) * mult;
}

/** ISO date (YYYY-MM-DD) from common sheet formats; undefined if not a date. */
export function parseDate(raw: string): string | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(v); // US m/d/y
  if (m) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(v);
  if (m) return iso(+m[1], +m[2], +m[3]);
  if (/^\d{5}$/.test(v)) {
    // spreadsheet serial date
    const d = new Date(Date.UTC(1899, 11, 30) + Number(v) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return undefined;
}

function iso(y: number, mo: number, d: number): string | undefined {
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return undefined;
  return dt.toISOString().slice(0, 10);
}

export function splitList(raw: string): string[] {
  return raw
    .split(/[;|,]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function normalizeSegment(raw: string): string | undefined {
  const v = raw.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (["ecommerce", "ecom", "ecomm", "dtc", "retail"].includes(v)) return "ecommerce";
  if (["saas", "software"].includes(v)) return "saas";
  return undefined;
}

export function headerKey(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9<]+/g, " ").trim();
}
