import { readFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "../config";
import { PAIN_TAGS, type PainTag } from "./call-taxonomy";

// The company that runs this app (the seller). Everything that names the product, its competitors, its pains,
// its approved claims, its public customer stories or its website comes from clients/company.json, so the same
// code works for any B2B company. Read once per process; tests swap it with setCompanyConfigForTest().

export interface Competitor {
  key: string; //      slug stored on accounts (competitor_tech keys, lost_reason_to, call_tool)
  name: string;
  domains: string[]; // never prospects
  aliases?: string[]; // other spellings seen in call notes / site scans
}

export interface Alternative {
  key: string;
  name: string;
}

export interface ProofConfig {
  key: string;
  name: string;
  domain?: string;
  url: string;
  line: string;
  segment: "ecommerce" | "saas" | "b2b";
  subsegments?: string[];
  revenue_usd?: number | null;
  left_tool?: string;
  pains?: string[];
  case_study?: boolean;
}

export interface CompanyConfig {
  name: string;
  site: string;
  domains: string[];
  app_hosts?: string[];
  internal_hosts?: string[];
  one_liner: string;
  category: string;
  product_noun?: string;
  icp?: string[];
  buyer_titles?: string[];
  /** Apollo departmental_head_count keys whose people are the buyer's team (default ["marketing"]). */
  buyer_departments?: string[];
  competitors?: Competitor[];
  alternatives?: Alternative[];
  pain_points?: { tag: string; text: string }[];
  value_props?: string[];
  offers?: string[];
  opener_rules?: string[];
  banned_phrases?: string[];
  proof?: ProofConfig[];
  site_paths?: Record<string, string>;
  app_paths?: string;
  topics?: { match: string; topic: string }[];
  best_fit_bands?: { segment: string; min_usd: number; max_usd: number }[];
}

let config: CompanyConfig | null = null;
let version = 0;

function check(raw: CompanyConfig): CompanyConfig {
  if (!raw.name?.trim()) throw new Error("clients/company.json: name is required");
  if (!Array.isArray(raw.domains)) throw new Error("clients/company.json: domains must be a list");
  // Competitor and alternative keys are inlined into SQL array literals (query.ts), so they must stay plain slugs.
  for (const c of raw.competitors ?? []) {
    if (!/^[a-z][a-z0-9_]*$/.test(c.key || "")) throw new Error(`clients/company.json: competitor key "${c.key}" must be a lowercase slug`);
  }
  for (const a of raw.alternatives ?? []) {
    if (!/^[a-z][a-z0-9_]*$/.test(a.key || "")) throw new Error(`clients/company.json: alternative key "${a.key}" must be a lowercase slug`);
  }
  for (const b of raw.best_fit_bands ?? []) {
    if (!/^[a-z_]+$/.test(String(b.segment ?? ""))) throw new Error(`clients/company.json: best_fit_bands segment "${b.segment}" must be a lowercase word`);
  }
  return raw;
}

/** The seller's config (clients/company.json). */
export function company(): CompanyConfig {
  if (config) return config;
  config = check(JSON.parse(readFileSync(join(projectRoot(), "clients", "company.json"), "utf8")) as CompanyConfig);
  version++;
  return config;
}

/** Test hook: use this config instead of clients/company.json (null = read the file again). */
export function setCompanyConfigForTest(cfg: CompanyConfig | null): void {
  config = cfg ? check(cfg) : null;
  version++;
  cache.clear();
}

// Derived values are cached per config version.
const cache = new Map<string, unknown>();
function memo<T>(key: string, make: () => T): T {
  company();
  const k = `${version}:${key}`;
  if (!cache.has(k)) cache.set(k, make());
  return cache.get(k) as T;
}

export const companyName = (): string => company().name;
export const companySite = (): string => company().site;
export const companyCategory = (): string => company().category || "the problem we solve";
export const productNoun = (): string => company().product_noun || `${company().name}`;

/** The seller's own domains, lowercase, without www. */
export function ownDomains(): string[] {
  return memo("own", () => company().domains.map((d) => d.toLowerCase().replace(/^www\./, "")));
}

/** True when this domain (or a subdomain of it) is the seller's own. */
export function isOwnDomain(domain: string | null | undefined): boolean {
  const d = (domain ?? "").toLowerCase().replace(/^www\./, "");
  return !!d && ownDomains().some((o) => d === o || d.endsWith(`.${o}`));
}

export function competitors(): Competitor[] {
  return company().competitors ?? [];
}

/** Competitor + alternative keys → display name. manual / in_house are always known. */
export function toolNames(): Record<string, string> {
  return memo("toolNames", () => {
    const out: Record<string, string> = { manual: "Doing it by hand", in_house: "In-house team" };
    for (const a of company().alternatives ?? []) out[a.key] = a.name;
    for (const c of competitors()) out[c.key] = c.name;
    return out;
  });
}

/** Every slug the model may use for a tool / option (competitors, then alternatives). */
export function toolSlugs(): string[] {
  return memo("toolSlugs", () => [...competitors().map((c) => c.key), ...Object.keys(toolNames()).filter((k) => !competitors().some((c) => c.key === k))]);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One regex per competitor: its name, aliases and domain stems as whole words. */
export function competitorPatterns(): Record<string, RegExp> {
  return memo("patterns", () => {
    const out: Record<string, RegExp> = {};
    for (const c of competitors()) {
      const words = [c.name, ...(c.aliases ?? []), ...c.domains.map((d) => d.replace(/^www\./, ""))].filter(Boolean);
      out[c.key] = new RegExp(`\\b(${[...new Set(words)].map((w) => escapeRe(w.toLowerCase()).replace(/\s+/g, "\\s*")).join("|")})\\b`, "i");
    }
    return out;
  });
}

/** A free-text tool name ("Rival Co", "rivalco.com") → competitor / alternative key, or null. */
export function matchTool(raw: string | null | undefined): string | null {
  const t = (raw ?? "").trim().toLowerCase();
  if (!t) return null;
  const slug = t.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (slug in toolNames()) return slug;
  for (const [key, re] of Object.entries(competitorPatterns())) if (re.test(t)) return key;
  for (const [key, name] of Object.entries(toolNames())) if (name.toLowerCase() === t) return key;
  return null;
}

/** Domains of every competitor (never prospects). */
export function competitorDomains(): string[] {
  return memo("compDomains", () => competitors().flatMap((c) => c.domains.map((d) => d.toLowerCase().replace(/^www\./, ""))));
}

/** The company's pain points with a valid fixed tag. */
export function painPoints(): { tag: PainTag; text: string }[] {
  return memo("pains", () => (company().pain_points ?? []).filter((p): p is { tag: PainTag; text: string } => (PAIN_TAGS as readonly string[]).includes(p.tag)));
}

/** Regex for a site path class (site_paths in company.json), or null when the class is not configured. */
export function sitePath(cls: string): RegExp | null {
  return memo(`path:${cls}`, () => {
    const p = company().site_paths?.[cls];
    return p ? new RegExp(p, "i") : null;
  });
}

/** Ordered [class, regex] pairs from site_paths. */
export function sitePathClasses(): [string, RegExp][] {
  return memo("pathClasses", () => Object.entries(company().site_paths ?? {}).filter(([, p]) => !!p).map(([k, p]) => [k, new RegExp(p, "i")] as [string, RegExp]));
}

/** Regex for paths that only exist inside the product, or null. */
export function appPaths(): RegExp | null {
  return memo("appPaths", () => (company().app_paths ? new RegExp(company().app_paths!, "i") : null));
}

/** "app" | "web" | "internal" | null (not ours) for a hostname. */
export function hostSurface(host: string): "app" | "web" | "internal" | null {
  const h = host.toLowerCase();
  const c = company();
  if ((c.app_hosts ?? []).map((x) => x.toLowerCase()).includes(h)) return "app";
  if ((c.internal_hosts ?? []).some((p) => new RegExp(p, "i").test(h))) return "internal";
  if (/^localhost$|\.vercel\.app$|^127\./.test(h)) return "internal";
  if (isOwnDomain(h)) return "web";
  return null;
}

/** What a visitor was reading, from the path of one of our pages (topics in company.json), or null. */
export function pageTopicFor(path: string): string | null {
  const p = path.replace(/^https?:\/\/[^/]+/, "").replace(/^(www\.)?[a-z0-9.-]+\.[a-z]{2,}(?=\/|$)/i, "").replace(/[?#].*$/, "").toLowerCase();
  for (const t of company().topics ?? []) {
    const m = p.match(new RegExp(t.match, "i"));
    if (m) return t.topic.replace("{1}", (m[1] ?? "").replace(/-/g, " "));
  }
  return null;
}

/**
 * The seller facts every model prompt starts from: who we are, what we sell, who buys, the competitors.
 * Prompts add their own task on top of this.
 */
export function companyFacts(): string {
  const c = company();
  const lines = [`${c.name} (${c.site}): ${c.one_liner}`];
  if (c.icp?.length) lines.push(`Who buys: ${c.icp.join("; ")}.`);
  if (competitors().length) lines.push(`Competitors: ${competitors().map((x) => x.name).join(", ")}.`);
  return lines.join("\n");
}

/** Apollo departments counted as the buyer's team (buyer_team_size). Default: marketing. */
export function buyerDepartments(): string[] {
  const list = (company().buyer_departments ?? []).map((d) => String(d).trim().toLowerCase()).filter((d) => /^[a-z_]+$/.test(d));
  return list.length ? list : ["marketing"];
}

/** Revenue bands where the company wins most (best_fit_bands), only well-formed entries. */
export function bestFitBands(): { segment: string; min: number; max: number }[] {
  return (company().best_fit_bands ?? [])
    .map((b) => ({ segment: String(b.segment), min: Number(b.min_usd), max: Number(b.max_usd) }))
    .filter((b) => /^[a-z_]+$/.test(b.segment) && Number.isFinite(b.min) && Number.isFinite(b.max) && b.max >= b.min);
}
