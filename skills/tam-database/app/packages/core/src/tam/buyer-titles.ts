import { company } from "./company";

// Buyer titles: the people who usually own the decision (clients/company.json buyer_titles, best first).
// Pure (no database, no network), so the brief, the contact sweeps and the tests share one matcher.
//
// A configured title such as "VP Marketing" matches any title holding all of its words in any order, with common
// spellings folded in ("VP" = vice president / SVP, "CMO" = chief marketing officer), e.g. "Vice President, Marketing"
// or "Marketing VP". Assistants, interns, advisors, board members and fractional roles never match.
// Founder / owner / CEO titles are left to the founder sweep (contacts-refresh.ts); they never count as a buyer hire.

const STOP = new Set(["of", "the", "and", "&", "for", "to", "in", "at", "a"]);
const SENIORITY = new Set(["vp", "head", "director", "chief", "officer", "senior", "sr", "lead", "manager", "svp", "evp", "global", "group", "president", "vice"]);
const SYNONYM: Record<string, string> = {
  vp: "vp|vice president|svp|evp",
  svp: "svp|senior vice president",
  cmo: "cmo|chief marketing officer",
  cfo: "cfo|chief financial officer",
  cro: "cro|chief revenue officer",
  coo: "coo|chief operating officer",
  cto: "cto|chief technology officer",
  ceo: "ceo|chief executive officer",
  ops: "ops|operations",
  operations: "operations|ops",
  demand: "demand",
  generation: "generation|gen",
};
export const FOUNDER_LIKE = /\b(founder|co-?founder|owner|ceo|chief executive|(?<!vice[\s-])president)\b/i;
const NOT_BUYER = /\b(assistant|associate|fractional|intern|student|former|ex-|advisor|adviser|board|recruiter|talent|freelance)\b/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w));

export interface BuyerTitle { title: string; key: string; rank: number; re: RegExp }

let cached: { cfg: object; list: BuyerTitle[] } | null = null;

/** Configured buyer titles (founder-like ones left out), best first, each with its matcher. */
export function buyerTitles(): BuyerTitle[] {
  const cfg = company();
  if (cached?.cfg === cfg) return cached.list;
  const titles = (cfg.buyer_titles ?? []).filter((t) => t.trim() && !FOUNDER_LIKE.test(t));
  const list = titles.map((title, i) => {
    const look = words(title).map((w) => `(?=.*\\b(?:${SYNONYM[w] ?? esc(w)})\\b)`).join("");
    return { title, key: words(title).join("_").replace(/[^a-z0-9_]/g, ""), rank: titles.length - i, re: new RegExp(`^${look}`, "i") };
  });
  cached = { cfg, list };
  return list;
}

/** The best configured buyer title this job title matches, or null. */
export function matchBuyerTitle(title: string | null | undefined): BuyerTitle | null {
  const t = (title ?? "").trim();
  if (!t || NOT_BUYER.test(t) || FOUNDER_LIKE.test(t)) return null;
  for (const b of buyerTitles()) if (b.re.test(t)) return b;
  return null;
}

/**
 * The function word of each buyer title (its first word that isn't a seniority word: "Head of Growth" → growth,
 * "Marketing Operations" → marketing, "CMO" → marketing). A title with one of them is in the buying team.
 */
export function buyerFunctionWords(): string[] {
  const out = new Set<string>();
  for (const t of company().buyer_titles ?? []) {
    if (FOUNDER_LIKE.test(t)) continue;
    const w = words(t).find((x) => !SENIORITY.has(x));
    if (!w) continue;
    out.add(/^c[a-z]o$/.test(w) ? (SYNONYM[w]?.split("|")[1]?.split(" ")[1] ?? w) : w); // cmo -> marketing
  }
  return [...out].filter((w) => /^[a-z]+$/.test(w));
}

/** Any title in the buying team's function (looser than matchBuyerTitle). */
export function inBuyerFunction(title: string | null | undefined): boolean {
  const t = (title ?? "").toLowerCase();
  if (!t || NOT_BUYER.test(t)) return false;
  if (matchBuyerTitle(title)) return true;
  return buyerFunctionWords().some((w) => new RegExp(`\\b${w}`, "i").test(t));
}
