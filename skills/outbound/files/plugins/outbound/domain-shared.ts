export const draftStatuses = [
  "drafted",
  "approved",
  "sent",
  "discarded",
  "blocked",
] as const;
export type DraftStatus = (typeof draftStatuses)[number];
export const sendStates = [
  "reserved",
  "sent",
  "failed",
  "unverified",
  "blocked",
] as const;
export type SendState = (typeof sendStates)[number];
export const sections = [
  { id: "campaigns", label: "Campaigns" },
  { id: "unibox", label: "Unibox" },
  { id: "playbooks", label: "Playbooks" },
  { id: "leads", label: "Leads" },
  { id: "sends", label: "Sends" },
  { id: "usage", label: "Usage" },
  { id: "settings", label: "Settings" },
] as const;
export type CampaignStats = {
  leads: number;
  contacted: number;
  sent: number;
  opens: number;
  replies: number;
  bounced: number;
  unsubscribed: number;
};

export const draftFailurePrefix = "Draft generation failed: ";
