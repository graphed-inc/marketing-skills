export const aisSections = [
  {
    id: "overview",
    label: "Overview",
    description:
      "Track how often AI answers mention your brand and who they recommend.",
  },
  {
    id: "plan",
    label: "Action plan",
    description: "Prioritize findings from your latest visibility check.",
  },
  {
    id: "prompts",
    label: "Prompts",
    description: "See which engines name you for each buyer question.",
  },
  {
    id: "competitors",
    label: "Competitors",
    description:
      "Compare your brand and rivals across the same set of answers.",
  },
  {
    id: "citations",
    label: "Citations",
    description:
      "See which sources AI answers cite and where rival mentions come from.",
  },
  {
    id: "facts",
    label: "Facts",
    description:
      "Review claims that contradict the facts in your brand profile.",
  },
  {
    id: "traffic",
    label: "Traffic",
    description:
      "Follow AI referrals and the questions people search for on Google.",
  },
  {
    id: "usage",
    label: "Usage",
    description: "Review the credit usage recorded for checks and tools.",
  },
  {
    id: "settings",
    label: "Settings",
    description:
      "Manage your brand profile, data sources, engines and check schedule.",
  },
] as const;

export type AisSection = (typeof aisSections)[number];
