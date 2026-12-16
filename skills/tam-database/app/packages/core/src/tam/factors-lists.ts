import { company, competitorDomains, ownDomains, type CompanyConfig } from "./company";

// Domains whose website activity never counts: our own and our competitors' (clients/company.json),
// marketplaces / platforms, and the ISPs / clouds / big-tech networks visitors resolve to. Some of them can
// sit in an imported TAM sheet, so this list also excludes them from activity filters.
export const BLOCKED_DOMAINS = new Set([
  // marketplaces and commerce platforms
  "etsy.com", "amazon.com", "walmart.com", "ebay.com", "shopify.com", "faire.com", "stripe.com",
  // ISPs, telecom, clouds, big tech (visitors resolve to them; never the buyer)
  "google.com", "linkedin.com", "reddit.com", "xfinity.com", "comcast.com", "comcast.net", "hpe.com", "hp.com", "microsoft.com",
  "apple.com", "meta.com", "facebook.com", "zohomail.com", "ovhcloud.com", "cloudflare.com", "akamai.com", "verizon.com",
  "att.com", "charter.com", "t-mobile.com", "spectrum.com", "googlefiber.net", "proton.me", "bit.ly", "cox.net", "cox.com",
  "brightspeed.com", "breezeline.com", "frontier.com", "centurylink.com", "lumen.com", "windstream.com", "rogers.com",
  "bell.ca", "telus.com", "shaw.ca", "videotron.com", "starlink.com", "spacex.com", "amazonaws.com", "oracle.com", "ibm.com",
  "salesforce.com", "adobe.com", "intuit.com", "gmail.com", "yahoo.com", "outlook.com", "icloud.com", "hotmail.com",
]);

let blockedFor: CompanyConfig | null = null;
let blocked = BLOCKED_DOMAINS;
/** BLOCKED_DOMAINS plus our own and our competitors' domains (clients/company.json). */
export function blockedDomains(): Set<string> {
  const c = company();
  if (blockedFor !== c) {
    blocked = new Set([...BLOCKED_DOMAINS, ...ownDomains(), ...competitorDomains()]);
    blockedFor = c;
  }
  return blocked;
}

// ---- journey queue junk filter ------------------------------------------------------------
// journeyTargets() spends one Factors API call per queued domain. Free-mail/ISP hosts, throwaway
// hosting subdomains and malformed strings never lead to a buyer, so they are dropped before queuing.

/** Free-mail, webmail and ISP roots not already in blockedDomains() (the whole root and every subdomain of it). */
export const JUNK_ROOTS = new Set([
  "msn.com", "aol.com", "live.com", "bing.com", "office.com", "office365.com", "protonmail.com", "mail.com", "gmx.com", "gmx.net",
  "yandex.com", "yandex.ru", "qq.com", "163.com", "126.com", "sbcglobal.net", "att.net", "bellsouth.net", "earthlink.net",
  "optonline.net", "rr.com", "verizon.net", "juno.com", "netzero.net", "windstream.net", "mindspring.com", "me.com", "mac.com",
  "googlemail.com", "ymail.com", "rocketmail.com", "msft.net", "microsoftonline.com", "outlook.office365.com", "live.net",
]);

/** Throwaway-hosting / preview / tenant suffixes: a subdomain here is a scratch deploy or a tenant, not a company. */
export const JUNK_SUFFIXES = [
  ".now.sh", ".vercel.app", ".netlify.app", ".herokuapp.com", ".onmicrosoft.com", ".github.io", ".gitlab.io", ".pages.dev",
  ".workers.dev", ".azurewebsites.net", ".cloudfront.net", ".amazonaws.com", ".googleusercontent.com", ".appspot.com", ".web.app",
  ".firebaseapp.com", ".ngrok.io", ".ngrok-free.app", ".trycloudflare.com", ".repl.co", ".glitch.me", ".fly.dev", ".onrender.com",
  ".railway.app", ".azureedge.net", ".sharepoint.com", ".compute.amazonaws.com", ".bc.googleusercontent.com", ".localhost", ".local", ".internal",
];

// TLDs that start like a common one but are not real (aol.comitem, x.comsite). Real ones are excepted.
const FAKE_TLD = /^(com|net|org|edu|gov|biz|info)[a-z]+$/;
const REAL_LONG_TLDS = new Set(["company", "community", "computer", "compare", "commbank", "comsec", "network", "netflix", "netbank", "organic", "education", "gov"]);

/** Why a domain must not be queued for a journey call, or null. Pure and cheap. */
export function journeyJunkReason(raw: string): string | null {
  const domain = raw.trim().toLowerCase();
  if (!domain || domain.length > 253) return "empty or too long";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(domain)) return "ip address";
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)) return "malformed domain";
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  if (!/^[a-z]{2,}$|^xn--[a-z0-9-]+$/.test(tld)) return "malformed domain";
  if (FAKE_TLD.test(tld) && !REAL_LONG_TLDS.has(tld)) return "malformed domain (not a real TLD)";
  const labels = domain.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const root = labels.slice(i).join(".");
    if (JUNK_ROOTS.has(root)) return "free-mail or ISP host";
    if (blockedDomains().has(root)) return "ISP, big-tech, competitor or own domain";
  }
  if (JUNK_SUFFIXES.some((s) => domain.endsWith(s))) return "throwaway hosting subdomain";
  return null;
}

/** Drops junk domains, keeping the order of the rest. */
export function filterJourneyDomains(domains: string[]): { kept: string[]; dropped: { domain: string; reason: string }[] } {
  const kept: string[] = [];
  const dropped: { domain: string; reason: string }[] = [];
  for (const d of domains) {
    const reason = journeyJunkReason(d);
    if (reason) dropped.push({ domain: d, reason });
    else kept.push(d);
  }
  return { kept, dropped };
}
