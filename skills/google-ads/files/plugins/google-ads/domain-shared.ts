import { z } from "zod";
import type { CampaignRole } from "./settings-shared.js";
export const kinds = [
  "negative",
  "promote",
  "seed",
  "pause",
  "budget",
] as const;
export const classifications = [
  "relevant",
  "irrelevant",
  "brand",
  "unclassified",
] as const;
export type Classification = (typeof classifications)[number];
export const matchType = z.enum(["EXACT", "PHRASE", "BROAD"]);
type MatchType = z.output<typeof matchType>;
type Target = { campaignId: string; campaign: string };
type Group = { adGroupId: string; adGroup: string };
export type Change = Target &
  (
    | {
        kind: "negative";
        term: string;
        matchType: MatchType;
        adGroupId?: string;
        adGroup?: string;
      }
    | {
        kind: "promote";
        term: string;
        matchType: "EXACT";
        adGroup: string;
        testingCampaign: string;
      }
    | (Group & { kind: "seed"; term: string; matchType: MatchType })
    | (Group & { kind: "pause" })
    | {
        kind: "budget";
        budgetId: string;
        nextDaily: number;
        counter: Target & { budgetId: string; nextDaily: number };
      }
  );
export type ProposalStatus =
  | "proposed"
  | "approved"
  | "rejected"
  | "applied"
  | "failed"
  | "blocked-by-guard";
export type Evidence = {
  spend?: number;
  conversions?: number;
  lookbackDays?: number;
  /** The figures cover the whole campaign. Older proposals lack it. */
  scope?: "campaign";
  classification?: Classification;
  note?: string;
};
export type Draft = {
  kind: Change["kind"];
  change: Change;
  reason: string;
  evidence: Evidence;
};
export type Proposal = Draft & {
  id: string;
  status: ProposalStatus;
  guard: string | null;
};
export const adGroupOnlyNotice =
  "Measured in one ad group only. Reject it and run a new review for campaign-wide figures.";
/** Reviews once judged a search term on a single ad group, which can hide its conversions elsewhere. */
export function isAdGroupOnly({
  change,
  evidence,
}: Pick<Draft, "change" | "evidence">) {
  return (
    (change.kind === "negative" || change.kind === "promote") &&
    evidence.scope !== "campaign"
  );
}
export type Metrics = {
  spend: number;
  conversions: number;
  impressions: number;
  clicks: number;
  cpa: number | null;
};
export type Campaign = Metrics & {
  campaignId: string;
  name: string;
  campaign: CampaignRole | "other";
};
export type Overview = {
  scoreboard: Campaign[];
  trend: { day: string; spend: number; conversions: number }[];
  health: {
    name: string;
    campaignId: string;
    recent: number;
    baseline: number;
    status: "healthy" | "watch" | "no data";
  }[];
  lagHours: number | null;
  start: string | null;
  end: string | null;
};
export type SearchTerm = Metrics & {
  term: string;
  campaign: CampaignRole | "other";
  campaignId: string;
  adGroupId: string | null;
  adGroupName: string | null;
  classification: Classification;
};
export type Keyword = {
  campaign: string;
  campaignId: string;
  adGroupId: string;
  adGroupName: string;
  term: string;
  matchType: string;
  status: string;
  negative: boolean;
};
