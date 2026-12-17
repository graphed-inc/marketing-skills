import { isAdGroupOnly, type Change, type Proposal } from "./domain-shared.js";

export const sections = [
  { id: "overview", label: "Overview" },
  { id: "proposals", label: "Proposals" },
  { id: "search-terms", label: "Search terms" },
  { id: "history", label: "History" },
  { id: "usage", label: "Usage" },
  { id: "settings", label: "Settings" },
] as const;
export type Section = (typeof sections)[number]["id"];
export const kindLabels: Record<Change["kind"], string> = {
  negative: "Negative keywords",
  promote: "Promote to Winners",
  seed: "Seed Testing",
  pause: "Pause ad groups",
  budget: "Budget moves",
};

export function proposalTitle(change: Change) {
  if ("term" in change) return change.term;
  if (change.kind === "pause") return change.adGroup;
  return `${change.campaign} → ${change.counter.campaign}`;
}

const matchLabels = { EXACT: "Exact", PHRASE: "Phrase", BROAD: "Broad" };
function csvCell(value: string | number) {
  const text = String(value);
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

/** Splits approved proposals into those the export includes and those it leaves out. */
export function approvedProposals(proposals: Proposal[]) {
  const approved = proposals.filter(({ status }) => status === "approved");
  return {
    exported: approved.filter((proposal) => !isAdGroupOnly(proposal)),
    leftOut: approved.filter(isAdGroupOnly),
  };
}

export function approvedCsv(proposals: Proposal[]) {
  const rows: (string | number)[][] = [
    [
      "Campaign",
      "Ad group",
      "Keyword",
      "Match type",
      "Action",
      "Campaign daily budget",
      "Ad group status",
      "Criterion type",
    ],
  ];
  for (const { change } of approvedProposals(proposals).exported) {
    const { campaign } = change;
    if (change.kind === "budget") {
      rows.push(
        [campaign, "", "", "", "Set budget", change.nextDaily],
        [
          change.counter.campaign,
          "",
          "",
          "",
          "Set budget",
          change.counter.nextDaily,
        ],
      );
    } else if (change.kind === "pause") {
      rows.push([campaign, change.adGroup, "", "", "Pause", "", "Paused"]);
    } else {
      const match = matchLabels[change.matchType];
      if (change.kind === "negative") {
        rows.push([
          campaign,
          change.adGroup ?? "",
          change.term,
          `Negative ${match.toLowerCase()}`,
          "Add negative",
          "",
          "",
          change.adGroup ? "Negative" : "Campaign negative",
        ]);
      } else {
        rows.push([
          campaign,
          change.adGroup,
          change.term,
          match,
          "Add keyword",
        ]);
        if (change.kind === "promote")
          rows.push([
            change.testingCampaign,
            "",
            change.term,
            "Negative exact",
            "Add negative",
            "",
            "",
            "Campaign negative",
          ]);
      }
    }
  }
  return (
    rows
      .map((row) =>
        Array.from({ length: 8 }, (_, index) => csvCell(row[index] ?? "")).join(
          ",",
        ),
      )
      .join("\r\n") + "\r\n"
  );
}
