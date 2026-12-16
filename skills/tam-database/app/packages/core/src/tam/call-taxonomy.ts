// Fixed vocabularies for call intel, shared by call-intel.ts, query.ts, why-now.ts and the
// dashboard. No imports, so the dashboard can use the labels without pulling in the extraction code.

/** The real reason a deal was lost, read from the rep's fields plus the calls before the loss. */
export const LOST_REASONS = [
  "chose_competitor", //   picked another vendor over us
  "renewed_incumbent", //  stayed with / renewed the vendor they already had
  "in_house", //           kept doing it themselves
  "agency_or_firm", //     an agency, freelancer or outside firm handles it
  "integration_missing", // we lacked an integration they need
  "feature_gap", //        we lacked a capability
  "price", //              too expensive / no budget
  "no_value", //           not painful enough to pay to fix
  "too_early", //          the need isn't big enough yet ("too early")
  "timing", //             waiting for a stated reason (migration, busy season, fiscal year)
  "internal_change", //    acquisition, shutdown, system migration, leadership change
  "trust_references", //   wanted proof or references we couldn't give, or doubted accuracy
  "not_icp", //            wrong fit or bad lead
  "went_dark", //          stopped responding, nothing explains why
  "other",
] as const;
export type LostReason = (typeof LOST_REASONS)[number];

export const LOST_REASON_LABEL: Record<LostReason, string> = {
  chose_competitor: "Chose a competitor",
  renewed_incumbent: "Renewed their current tool",
  in_house: "Kept it in-house",
  agency_or_firm: "An agency / outside firm handles it",
  integration_missing: "Integration missing",
  feature_gap: "Feature gap",
  price: "Price / budget",
  no_value: "Didn't see the value",
  too_early: "Too early for them",
  timing: "Timing",
  internal_change: "Internal change",
  trust_references: "Trust / references",
  not_icp: "Not a fit",
  went_dark: "Went dark",
  other: "Other",
};

/** Lost reasons worth a win-back (they earn the why-now "lost" weight; went dark / not a fit don't). */
export const WINBACK_REASONS: readonly LostReason[] = [
  "chose_competitor", "renewed_incumbent", "in_house", "agency_or_firm", "integration_missing", "feature_gap", "price", "timing", "trust_references",
];

/** HubSpot lost-reason picklist option (clients/hubspot.json fields.lost_reason_picklist) → our reason (null = ignore the deal: test, duplicate). */
export const PICKLIST_REASON: Record<string, LostReason | null> = {
  "no response / went dark": "went_dark",
  "no show": "went_dark",
  "unworked / expired": "went_dark",
  "timing": "timing",
  "not icp": "not_icp",
  "bad lead data": "not_icp",
  "integration missing": "integration_missing",
  "staying with competitor / use competitor": "renewed_incumbent",
  "product limitation / feature gap": "feature_gap",
  "doesn’t see value": "no_value",
  "doesn't see value": "no_value",
  "no budget": "price",
  "pricing concern": "price",
  "company closed": "internal_change",
  "went out of business": "internal_change",
  "unknown": "other",
  "test / internal": null,
  "duplicate": null,
};

/** Reasons that mean the same thing when comparing the real reason with the rep's picklist. */
export const LOST_REASON_GROUP: Record<LostReason, string> = {
  chose_competitor: "competitor", renewed_incumbent: "competitor", in_house: "diy", agency_or_firm: "diy",
  integration_missing: "product", feature_gap: "product", price: "price", no_value: "value", too_early: "value",
  timing: "timing", internal_change: "timing", trust_references: "trust", not_icp: "fit", went_dark: "dark", other: "other",
};

/** The first picklist value we recognize (deals can carry "a;b"). undefined = none recognized. */
export function picklistReason(raw: string | null | undefined): { rep: string; reason: LostReason | null } | undefined {
  for (const v of (raw ?? "").split(";").map((s) => s.trim()).filter(Boolean)) {
    const key = v.toLowerCase();
    if (key in PICKLIST_REASON) return { rep: v, reason: PICKLIST_REASON[key] };
  }
  const first = (raw ?? "").split(";").map((s) => s.trim()).find(Boolean);
  return first ? { rep: first, reason: "other" } : undefined;
}

/**
 * Buyer pains, tagged so they can be filtered and counted. The tags are generic on purpose; clients/company.json
 * (pain_points) tells the model what each one sounds like for this company's buyers. The model keeps the specifics
 * in call_pains.
 */
export const PAIN_TAGS = [
  "cost", //               vendor / agency price, price increases, fees that grow with volume
  "support", //            slow or poor vendor support
  "manual_work", //        doing it by hand, spreadsheets, hours spent
  "team_capacity", //      no team or too few people to do it
  "reporting", //          no clear reporting, attribution or visibility
  "data_quality", //       wrong, missing or untrusted data
  "integration_sync", //   data missing between systems, broken connectors
  "results", //            the current approach isn't performing
  "speed", //              too slow to set up, ship or change
  "tool_sprawl", //        too many tools / vendors to manage
  "onboarding", //         hard to set up or learn
  "growth", //             new markets, new channels, scaling volume
] as const;
export type PainTag = (typeof PAIN_TAGS)[number];

export const PAIN_LABEL: Record<PainTag, string> = {
  cost: "Cost / price increases",
  support: "Poor support",
  manual_work: "Manual work",
  team_capacity: "No team / bandwidth",
  reporting: "Reporting / attribution",
  data_quality: "Data quality",
  integration_sync: "Integration / data sync",
  results: "Poor results",
  speed: "Too slow",
  tool_sprawl: "Too many tools",
  onboarding: "Hard to set up",
  growth: "Scaling / growth",
};
