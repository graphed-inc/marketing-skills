// Subdomain cleanup. Pure classification; the apply/undo SQL lives in subdomains-run.ts.
//
// Why: 9.8K active accounts are subdomains (shop.brand.com, ca.brand.com). Code across the repo already
// rolls subdomain activity up to the brand through accounts.aliases and skips hosted-store subdomains
// through accounts.hosted_store, but nothing ever filled either. The importer only sets hosted_store for the
// handful of platform suffixes in normalize.ts (*.myshopify.com ...), and the TAM sheet carries none of those,
// so it never fires.

export type SubdomainClass = "hosted" | "brand_alias" | "institution" | "standalone";

/** Platforms whose subdomains are separate businesses (tenants, builders, resale/partner stores). */
export const HOSTING_PLATFORMS = new Set([
  // from normalize.ts HOSTED_STORE_SUFFIXES
  "myshopify.com", "mybigcommerce.com", "squarespace.com", "wixsite.com", "square.site", "ecwid.com", "company.site", "etsy.com",
  "storenvy.com", "bigcartel.com",
  // more site / store / page builders and free hosts
  "wixstudio.io", "wix.com", "weebly.com", "webflow.io", "framer.website", "framer.app", "carrd.co", "strikingly.com", "mystrikingly.com",
  "webador.com", "jimdosite.com", "jimdofree.com", "godaddysites.com", "hostingersite.com", "wpengine.com", "wpenginepowered.com",
  "wordpress.com", "blogspot.com", "tumblr.com", "mailchimpsites.com", "ucraft.net", "site123.me", "duda.co", "dudaone.com",
  "bigcommerce.com", "shopify.com", "shopifypreview.com", "myshopify.io", "ecomsite.com", "mystagingwebsite.com", "shopsettings.com",
  "myspreadshop.com", "spreadshirt.com", "teespring.com", "bonfire.com", "zenfolio.com", "smugmug.com", "bandcamp.com", "gumroad.com",
  "substack.com", "ghost.io", "typedream.site", "notion.site", "super.site", "myportfolio.com", "format.com", "pixieset.com",
  "vercel.app", "netlify.app", "herokuapp.com", "github.io", "pages.dev", "azurewebsites.net", "onrender.com", "fly.dev",
  "us.com", "uk.com", "eu.com", "br.com", "co.com", "us.org",
]);

/** Common brand-owned prefixes: regional, commerce, support, B2B, and non-production hosts of the same company. */
export const COMMON_PREFIXES = new Set([
  "shop", "store", "stores", "buy", "order", "orders", "checkout", "cart", "secure", "pay", "my", "m", "mobile", "web", "online",
  "wholesale", "b2b", "trade", "pro", "business", "corporate", "partners", "dealer", "dealers", "retail", "outlet", "gifts", "giftshop",
  "merch", "swag", "gear", "apparel", "parts", "tickets", "marketplace", "resale", "subscribe", "try", "learn", "portal", "help",
  "support", "care", "locations", "international", "intl", "global", "usa", "us", "canada", "uk", "eu", "au", "nz", "mx", "en",
  "shopus", "shop-us", "store-us", "shopca", "shop-ca", "shopuk", "shop-uk", "shopeu", "shop-eu", "shopau", "shop-au", "storeus", "storeca",
  // non-production hosts of the same site
  "stage", "stg", "staging", "uat", "qa", "dev", "test", "preprod", "prod", "mcprod", "sandbox", "demo", "beta",
]);
const COMMON_PREFIX_RE = /^[a-z]{2}(-[a-z]{2,4})?$|^(shop|store|stores|buy|wholesale|b2b|checkout|outlet)-?[a-z]{2}$/; // en, de, en-us, shop-us, wholesale-us

/** Second-level labels that make a ccTLD a public suffix (co.uk, com.au). */
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac", "or", "ne", "go", "gob", "mil", "nom", "ltd", "plc", "sch", "k12", "gouv", "govt", "nhs", "id", "biz", "ind", "gen", "web", "me"]);

export interface RootInfo {
  domain: string;
  /** registrable domain (brand.com, brand.co.uk) */
  root: string;
  /** labels left of the registrable domain, e.g. ["shop"] */
  prefix: string[];
  isSubdomain: boolean;
}

export function splitDomain(domain: string): RootInfo {
  const labels = domain.toLowerCase().split(".");
  let keep = 2;
  const tld = labels[labels.length - 1];
  const sld = labels[labels.length - 2];
  if (labels.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(sld)) keep = 3;
  if (labels.length <= keep) return { domain, root: domain, prefix: [], isSubdomain: false };
  return { domain, root: labels.slice(-keep).join("."), prefix: labels.slice(0, -keep), isSubdomain: true };
}

export function isCommonPrefix(prefix: string[]): boolean {
  return prefix.length > 0 && prefix.every((l) => COMMON_PREFIXES.has(l) || COMMON_PREFIX_RE.test(l));
}

const INSTITUTION_TLD = /\.(edu|gov|mil|int|org)$|\.(ac|edu|gov|gouv|govt|gc|mil|sch|nhs)\.[a-z]{2}$|\.k12\.[a-z]{2}\.us$/;
const INSTITUTION_WORD = /(^|[.-])(university|college|schooldistrict|isd|usd|library|libraries|museum|hospital|church|k12)([.-]|$)|^(univ|uni)[.-]/;

export function institutionReason(root: string): string | null {
  const m = INSTITUTION_TLD.exec(root);
  if (m) return `root ${root} is an education/government/non-profit domain`;
  if (INSTITUTION_WORD.test(root)) return `root ${root} looks like an institution`;
  return null;
}

export function hostingPlatform(root: string): boolean {
  return HOSTING_PLATFORMS.has(root);
}

const NAME_NOISE = /\b(inc|llc|ltd|co|corp|corporation|company|the|usa|us|store|shop|official|online)\b/g;
export function normName(n: string | null | undefined): string {
  return (n ?? "").toLowerCase().replace(/&/g, "and").replace(NAME_NOISE, " ").replace(/[^a-z0-9]+/g, "");
}

export interface SubdomainSide {
  domain: string;
  segment: string | null;
  name: string | null;
  crmCompanyId: string | null;
  revenueUsd?: number | null;
}

export interface ClassifyInput {
  child: SubdomainSide;
  /** the registrable-domain account when it is an ACTIVE TAM account, else null */
  parent: SubdomainSide | null;
  /** active TAM accounts under the same registrable domain whose prefix is NOT a common one */
  uncommonSiblings: number;
}

export interface Classification {
  class: SubdomainClass;
  reason: string;
  /** brand_alias only: the child has revenue and the parent has none (or less); aliased anyway, owner decides later */
  childRicher?: boolean;
}

/** More unrelated (non-common-prefix) subdomain children than this under one root means a hosting platform or partner network. */
export const MANY_CHILDREN_THRESHOLD = 8;

export function classifySubdomain(i: ClassifyInput): Classification {
  const info = splitDomain(i.child.domain);
  if (!info.isSubdomain) return { class: "standalone", reason: "not a subdomain" };
  const root = info.root;
  const common = isCommonPrefix(info.prefix);

  if (hostingPlatform(root)) return { class: "hosted", reason: `${root} is a site/store hosting platform` };
  const inst = institutionReason(root);
  if (inst) return { class: "institution", reason: inst };
  if (!common && i.uncommonSiblings > MANY_CHILDREN_THRESHOLD) {
    return { class: "hosted", reason: `${root} has ${i.uncommonSiblings} unrelated subdomain accounts (hosting platform or partner network)` };
  }
  if (!i.parent) return { class: "standalone", reason: `parent ${root} is not an active TAM account` };

  const p = i.parent;
  const segOk = !i.child.segment || !p.segment || i.child.segment === p.segment;
  if (!segOk) return { class: "standalone", reason: `parent ${root} is in the TAM but segment differs (${i.child.segment} vs ${p.segment})` };

  const sameCrm = !!i.child.crmCompanyId && i.child.crmCompanyId === p.crmCompanyId;
  const cn = normName(i.child.name);
  const pn = normName(p.name);
  const nameMatch = cn.length >= 3 && pn.length >= 3 && (cn === pn || (Math.min(cn.length, pn.length) >= 5 && (cn.includes(pn) || pn.includes(cn))));
  const why = common ? `common prefix "${info.prefix.join(".")}"` : sameCrm ? "same HubSpot company" : nameMatch ? "matching name" : "";
  if (!why) return { class: "standalone", reason: `parent ${root} is in the TAM but prefix "${info.prefix.join(".")}" is not a regional/commerce prefix and name/CRM do not match` };

  const cr = i.child.revenueUsd ?? null;
  const pr = p.revenueUsd ?? null;
  const childRicher = cr != null && cr > 0 && (pr == null || pr <= 0 || cr > pr);
  return { class: "brand_alias", reason: `${why}; parent ${root} in TAM`, childRicher };
}
