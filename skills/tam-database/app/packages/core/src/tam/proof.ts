import { PAIN_TAGS, type PainTag } from "./call-taxonomy";
import { company, type CompanyConfig } from "./company";

// "Proof to use": the closest PUBLIC customer story for an account, so a rep can name a similar company in the first
// touch. The stories live in clients/company.json (proof): only customers whose stories are public belong there, never
// call quotes from enablement. Lines restate each public page's own headline; reps open the link before quoting a number.
//
// Matching is pure (no DB): sub-segment, then the tool they're on (a switch story from the same tool), then the pain
// from their calls, then segment and size.

export interface ProofStory {
  key: string;
  name: string;
  url: string;
  line: string; //            one sentence a rep can say
  segment: "ecommerce" | "saas" | "b2b";
  subsegments: string[]; //   TAM ecom_subsegment values it speaks to
  revenueUsd: number | null; // TAM estimate, for size closeness
  leftTool?: string; //       competitor or alternative key they switched from (company.json competitors / alternatives)
  pains: PainTag[];
  caseStudy: boolean; //      a full public story (stronger than a logo)
  domain: string | null; //   the customer's own domain: never shown to that same company
}

let cached: { cfg: CompanyConfig; list: ProofStory[] } | null = null;

/** The public stories from clients/company.json, mapped to ProofStory. */
export function proofStories(): ProofStory[] {
  const cfg = company();
  if (cached?.cfg === cfg) return cached.list;
  const list = (cfg.proof ?? []).map((p): ProofStory => ({
    key: p.key,
    name: p.name,
    url: p.url || cfg.site,
    line: p.line,
    segment: p.segment === "ecommerce" || p.segment === "saas" ? p.segment : "b2b",
    subsegments: p.subsegments ?? [],
    revenueUsd: p.revenue_usd ?? null,
    leftTool: p.left_tool || undefined,
    pains: (p.pains ?? []).filter((t): t is PainTag => (PAIN_TAGS as readonly string[]).includes(t)),
    caseStudy: !!p.case_study,
    domain: p.domain ? p.domain.toLowerCase().replace(/^www\./, "") : null,
  }));
  cached = { cfg, list };
  return list;
}

export interface ProofInput {
  domain?: string | null;
  tam_segment?: string | null;
  ecom_subsegment?: string | null;
  revenue_annual_usd?: string | number | null;
  call_pain_tags?: string[] | null;
  /** knownTool() from why-now.ts: the competitor they're on, or an alternative (manual, in_house, agency). */
  tool?: string | null;
}

/** The best public story for this account, or null when nothing fits better than a generic line. */
export function proofFor(a: ProofInput): ProofStory | null {
  const seg = a.tam_segment === "saas" ? "saas" : a.tam_segment === "ecommerce" ? "ecommerce" : null;
  const rev = a.revenue_annual_usd === null || a.revenue_annual_usd === undefined ? null : Number(a.revenue_annual_usd);
  const pains = new Set(a.call_pain_tags ?? []);
  const tool = a.tool ?? null;
  let best: { s: ProofStory; score: number } | null = null;
  for (const s of proofStories()) {
    if (a.domain && s.domain && (s.domain === a.domain || a.domain.endsWith(`.${s.domain}`))) continue; // never their own story
    let score = 0;
    if (seg && s.segment === seg) score += 2;
    else if (seg && s.segment !== "b2b") score -= 2;
    if (a.ecom_subsegment && s.subsegments.includes(a.ecom_subsegment) && a.ecom_subsegment !== "Other") score += 3;
    if (tool && s.leftTool === tool) score += 4;
    score += [...pains].filter((p) => s.pains.includes(p as PainTag)).length * 2;
    if (rev && s.revenueUsd) score += Math.max(0, 1 - Math.abs(Math.log10(rev / s.revenueUsd))); // within 10× gets up to 1
    if (s.caseStudy) score += 0.5;
    if (!best || score > best.score) best = { s, score };
  }
  // Below this it's only "same segment": not worth a line of its own.
  return best && best.score >= 3 ? best.s : null;
}
