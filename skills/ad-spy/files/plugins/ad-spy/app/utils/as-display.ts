export const platformNames = {
  meta: "Meta",
  google: "Google",
  linkedin: "LinkedIn",
};

export const adSpySections = [
  {
    id: "library",
    label: "Library",
    description:
      "Browse and compare the creative your competitors are running.",
  },
  {
    id: "competitors",
    label: "Competitors",
    description:
      "See who is advertising, where they show up, and which messages they repeat.",
  },
  {
    id: "gaps",
    label: "Gaps",
    description:
      "Compare what buyers ask for with what competing ads already cover.",
  },
  {
    id: "usage",
    label: "Usage",
    description: "Track billed tools and model activity across recent Runs.",
  },
  {
    id: "settings",
    label: "Settings",
    description:
      "Manage the brands, platforms, and budgets that shape your ad library.",
  },
] as const;
export type AsSection = (typeof adSpySections)[number];

export { formatCredits as credits } from "../../ai-cost.js";
export const percent = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(value);
export const shortDate = (value: string) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));

export { formatCreditEstimate as estimateText } from "../../ai-cost.js";

export function safeHttpUrl(value: string | null | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

export function gapLevel(score: number) {
  if (score >= 0.5) return "high";
  if (score >= 0.2) return "medium";
  if (score > 0) return "low";
  return "none";
}
