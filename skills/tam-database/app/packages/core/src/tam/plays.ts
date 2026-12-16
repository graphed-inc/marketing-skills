import { LOST_REASONS } from "./call-taxonomy";
import { companyCategory, companyName } from "./company";
import { DEFAULT_CRM_EXCLUDE } from "./crm-lifecycle";
import type { ExportFormat } from "./export";
import type { Filters } from "./query";

// Plays: ready-made account lists with the reason to act and the channel they fit.
// Each one is a filter set, so "View accounts" opens it on the Accounts page and every download format works.
//
// A play earns its card when it rests on a signal we derive (call intel, renewal estimates, dated hires, moved
// champions, store growth, site activity), not on a couple of filters anyone could set on Accounts.
//
// One funnel: stages run cold → warm by how much we know about them and how far they've engaged with us, not by
// list size (new stores breaking out is small but cold and growing). Open deals sit at the bottom: ads to the buying
// committee the rep isn't talking to. Lost-deal plays read the REAL lost reason from calls and rep notes
// (call-intel.ts), not the rep's picklist, which often says something else.
//
// Product words come from clients/company.json (companyName, companyCategory), so the copy fits any seller.

const NAME = companyName();
const CAT = companyCategory();

export const STAGES = [
  { key: "cold", title: "They fit, but don't know us", signal: "Fit only", know: "Segment, size and growth. No touch from us yet.", goal: "Get on their radar. Mostly ads; reps take the ones with a growth signal." },
  { key: "trigger", title: "Something just changed for them", signal: "A dated trigger", know: `A new leader in a buyer title, or someone who already uses ${NAME} just joined.`, goal: "Reach out first, while there's a reason to." },
  { key: "seen", title: "Seen our ads", signal: "Ad impressions", know: "LinkedIn shows our ads to them. They haven't visited.", goal: "Change the message or the channel." },
  { key: "site", title: "On our site", signal: "Site visits", know: "Which pages they read and when.", goal: "Respond while they're researching." },
  { key: "talked", title: "Talked to us, didn't buy", signal: "Calls + lost deals", know: "Their current tool, renewal date and the real reason we lost, from calls and deals.", goal: "Come back at the right time with an answer to why they said no." },
  { key: "deal", title: "Open deal", signal: "Live deal", know: "Everything above, plus a rep in an active deal.", goal: "Help the rep close: proof for the people who aren't on the calls." },
] as const;

export type StageKey = (typeof STAGES)[number]["key"];

export interface Play {
  slug: string;
  stage: StageKey;
  section?: "outreach" | "ads"; // ads = account lists for paid social (Primer / LinkedIn); primary download is the Primer upload
  angle?: string; //               ads only: the creative angle the list was built for
  title: string;
  why: string; //          the reason to reach out now
  who: "Reps" | "Marketing" | "Reps + Marketing";
  channel: string; //      how to run it
  primary: ExportFormat; // the download format the dialog suggests first
  source: string; //       where the signal comes from (shown on the card)
  emptyHint?: string; //   shown instead of "No accounts match today." when the list is naturally empty
  filters: Filters;
}

export const PLAYS: Play[] = [
  {
    slug: "on-site-now",
    stage: "site",
    title: "On our site in the last 14 days",
    why: "Researching right now. Fastest response wins.",
    who: "Reps",
    channel: "Call + personal email this week; check the account page for what they viewed",
    primary: "sequence",
    source: "Factors, daily",
    filters: { visited_within_days: 14, sort: "why_now" },
  },
  {
    slug: "pricing-or-comparison",
    stage: "site",
    title: "Read pricing, a comparison or sign-up (30 days)",
    why: "Bottom-of-funnel pages. They're comparing options.",
    who: "Reps + Marketing",
    channel: "Rep outreach + LinkedIn retargeting with comparison creative",
    primary: "linkedin",
    source: "Factors, daily",
    filters: { visited_within_days: 30, viewed: ["pricing", "demo", "compare", "compare_ad", "signup"], sort: "why_now" },
  },
  {
    slug: "new-store-breakout",
    stage: "cold",
    title: "New stores breaking out",
    why: "The newest of the new stores: found by Store Leads in the last 30 days and already $3M+, moved to Shopify Plus, trending on TikTok or growing fast. Worth a rep's email, not just an ad.",
    who: "Reps + Marketing",
    channel: `Founder/ops email within the week: ${CAT} at their growth rate; Meta + LinkedIn audience`,
    primary: "sequence",
    source: "Store Leads new-store feed + weekly growth check",
    filters: { found_by: ["storeleads_new"], added_within_days: 30, breakout: true, sort: "why_now" },
  },
  {
    slug: "audience-led-store",
    stage: "cold",
    title: "Huge following, small sales estimate",
    why: "Celebrity and creator stores. Store Leads estimates from traffic, so these out-sell their estimate and surge on every drop.",
    who: "Reps + Marketing",
    channel: "Reach the brand's operator before the next drop: demand at this audience size outgrows a small team fast",
    primary: "sequence",
    source: "Instagram follower counts + Store Leads sales estimates",
    filters: { segment: "ecommerce", followers_min: 100_000, audience_ratio_min: 100_000, root_domain: true, sort: "audience" },
  },
  {
    slug: "money-title-hire",
    stage: "trigger",
    title: "New hire in a buyer title",
    why: "Started in the last 120 days in one of the titles that buys from us (company.json buyer_titles). New leaders review their stack early, before habits set.",
    who: "Reps",
    channel: "Welcome-to-the-role email to the new hire + LinkedIn connect; the sequence file puts them first",
    primary: "sequence",
    source: "GetLeads role start dates, weekly",
    filters: { money_hire_within_days: 120, sort: "hire_newest" },
  },
  {
    slug: "champion-moved",
    stage: "trigger",
    title: "A customer's champion moved here",
    why: `Someone who already uses ${NAME} at a customer now works at this company.`,
    who: "Reps",
    channel: `Personal note from their old AE or CSM: congrats + bring ${NAME} with you`,
    primary: "sequence",
    source: "Customer buying-team contacts re-checked monthly (GetLeads)",
    filters: { champion: true, sort: "hire_newest" },
  },
  {
    slug: "competitor-renewal",
    stage: "talked",
    title: "Competitor renewal in the next 90 days",
    why: "We know their tool from a lost deal or a call. The renewal is the date they told us, or the anniversary of when they'd have started with us.",
    who: "Reps",
    channel: "Win-back email from the original AE: what changed since, migration help, timed before the renewal",
    primary: "sequence",
    source: "HubSpot deals + recorded calls, daily",
    filters: { on_competitor: true, renewal_within_days: 90, sort: "renewal_soonest" },
  },
  {
    slug: "on-a-competitor",
    stage: "talked",
    title: "On a competitor we know of",
    why: "Lost to it, or named it on a call. A switch story beats a cold pitch.",
    who: "Reps + Marketing",
    channel: "Competitor-switch sequence + LinkedIn ads with the matching comparison page",
    primary: "linkedin",
    source: "HubSpot deals + recorded calls, daily",
    filters: { on_competitor: true, sort: "why_now" },
  },
  {
    slug: "lost-to-manual",
    stage: "talked",
    title: "Kept it in-house, with an agency, or said it was too early",
    why: "Said no to buying last time: they'd do it themselves, an agency or outside firm had it, or it was too early. Growth since then makes all three hurt.",
    who: "Reps",
    channel: `Nurture email: what ${CAT} costs at their size now, with a customer story like them`,
    primary: "sequence",
    source: "Lost deals read with their recorded calls + rep notes, daily",
    filters: { lost_reason: ["in_house", "agency_or_firm", "too_early", "no_value"], sort: "why_now" },
  },
  {
    slug: "competitor-pain",
    stage: "talked",
    title: "On a competitor and unhappy with it",
    why: "They run a tool we know of and complained on a call about its cost or support. The switch case is already made; time it to the renewal.",
    who: "Reps",
    channel: "Switch email that names the complaint they gave, migration done for them; soonest renewals first",
    primary: "sequence",
    source: "recorded calls + lost deals, daily",
    filters: { on_competitor: true, pain: ["cost", "support"], sort: "renewal_soonest" },
  },
  {
    slug: "stuck-without-a-team",
    stage: "talked",
    title: "No team, no reporting, or poor results came up",
    why: "On a call they told us they lack the people to do it, can't see what's working, or the current approach isn't performing. That doesn't go away, and it costs more the longer it waits.",
    who: "Reps",
    channel: "Offer a short review of their setup; quote the problem they described",
    primary: "sequence",
    source: "Pain tags from their recorded calls, daily",
    filters: { pain: ["team_capacity", "reporting", "results"], sort: "why_now" },
  },
  {
    slug: "lost-revisit-due",
    stage: "talked",
    title: "A lost deal's come-back date is here",
    why: "When we lost, they or the rep named a time to come back (after a migration, a renewal, a busy season). That time is now.",
    who: "Reps",
    channel: "Personal email that quotes the reason they gave and asks if it's time",
    primary: "sequence",
    source: "Lost deals read with their recorded calls + rep notes, daily",
    filters: { revisit_within_days: 30, sort: "why_now" },
  },
  {
    slug: "lost-fixable",
    stage: "talked",
    title: "Lost for a reason we can answer now",
    why: "The real reason (from the calls, not the picklist) was a missing integration, a feature gap, price or wanting references. Check what's changed since.",
    who: "Reps + Marketing",
    channel: "Group by reason: integration/feature shipped, lower-tier pricing, a customer reference in their segment",
    primary: "sequence",
    source: "Lost deals read with their recorded calls + rep notes, daily",
    filters: { lost_reason: ["integration_missing", "feature_gap", "price", "trust_references"], sort: "why_now" },
  },
  {
    slug: "lost-back-on-site",
    stage: "talked",
    title: "Lost deal, back on our site",
    why: "We lost them once and they're researching again in the last 30 days. The account page shows the real reason we lost and what they're reading now.",
    who: "Reps",
    channel: "Same-week personal email from the original AE: answer the reason they said no, reference the pages they read",
    primary: "sequence",
    source: "Lost deals read with their recorded calls + Factors, daily",
    filters: { lost_reason: LOST_REASONS.filter((r) => r !== "not_icp"), visited_within_days: 30, sort: "last_visit" },
  },
  {
    slug: "integration-shipped",
    stage: "talked",
    title: "We built what they asked for",
    why: "They told us an integration was the reason they didn't buy, and we have since shipped it. The strongest reason to write back: the blocker is gone.",
    who: "Reps",
    channel: "Personal email from the original AE the week it ships: name the integration, offer a short setup call",
    primary: "sequence",
    source: "HubSpot deal field + lost reasons from calls, daily; shipped list kept in Admin",
    emptyHint: "Empty until an integration is marked shipped. Add shipped integrations in Admin.",
    filters: { integration_shipped: true, sort: "why_now" },
  },
  {
    slug: "went-dark",
    stage: "site",
    title: "Went dark",
    why: "Visited a lot, then stopped. Often stalled, not lost.",
    who: "Reps + Marketing",
    channel: "Re-engagement email + retargeting",
    primary: "linkedin",
    source: "Factors, daily",
    filters: { trend: ["dark"], sort: "why_now" },
  },
  // Sign-ups from the HubSpot sign-up form (clients/hubspot.json signup_form_id), with what the product wrote on the
  // contact. "Never booked" = no deal of any kind: the default exclusions plus lost.
  {
    slug: "signed-up-never-booked",
    stage: "site",
    title: "Signed up, never booked",
    why: "They signed up for our product in the last year and nobody has talked to them yet. They know the problem.",
    who: "Reps",
    channel: "Email the person who signed up: offer to walk through their setup and what teams like theirs do next",
    primary: "sequence",
    source: "HubSpot sign-up form + what the product wrote on the contact, daily",
    emptyHint: "Empty until clients/hubspot.json names the sign-up form (signup_form_id).",
    filters: { signup_within_days: 365, crm_exclude: [...DEFAULT_CRM_EXCLUDE, "lost"], sort: "why_now" },
  },
  // Every ecom store rechecked in Store Leads (weekly at $5–75M, monthly otherwise).
  {
    slug: "store-growing",
    stage: "trigger",
    title: "Established store just jumped",
    why: `Traffic up 30%+ in a month or two, a move to Shopify Plus, a platform switch or a trending tag. Growth and new systems are when ${CAT} breaks.`,
    who: "Reps + Marketing",
    channel: `Email the founder or the buyer about ${CAT} at their new volume`,
    primary: "sequence",
    source: "Store Leads, weekly for $5–75M stores, monthly for the rest",
    filters: { store_growth: true, sort: "why_now" },
  },
];

// Ad audiences: account lists to target with ads, where being specific should beat the broad ICP audience.
// Primary download = the Primer account upload (merchant_name, domain_url, linkedin_url).
// "Best fit" should come from where your customers actually are (customers per 1K accounts by revenue band): the
// biggest companies are often NOT the best tier. Tune the revenue bands below to your own customer density.
export const AD_PLAYS: Play[] = [
  {
    slug: "ads-new-stores-2m",
    stage: "cold",
    section: "ads",
    title: "New stores already doing $2M+",
    why: "Store first seen in the last 12 months and already estimated at $2M+ a year. Too new to be in anyone's targeting yet, so we're first in their feed.",
    angle: `Set up ${CAT} right from day one, before the mess builds up.`,
    who: "Marketing",
    channel: "Primer → Meta + LinkedIn; new-store creative, not the generic ICP ads",
    primary: "primer",
    source: "Store Leads first-seen date + sales estimate (some are re-platforms, also a moment to change tools)",
    filters: { segment: "ecommerce", revenue_min: 2_000_000, store_age_max_years: 1, root_domain: true, sort: "store_newest" },
  },
  {
    slug: "ads-best-fit-ecom-unreached",
    stage: "cold",
    section: "ads",
    title: "Best-fit ecom brands we've never reached",
    why: "$5M–$75M stores in the sub-segments where our customers cluster. Never on our site, no LinkedIn impression in 90 days, never contacted.",
    angle: "Category-specific proof: name their sub-segment and show a customer like them.",
    who: "Marketing",
    channel: "Primer → Meta + LinkedIn awareness; split the file by sub-segment for matching creative",
    primary: "primer",
    source: "Customer density by sub-segment (live) + Factors site + LinkedIn impressions + HubSpot",
    filters: { segment: "ecommerce", revenue_min: 5_000_000, revenue_max: 75_000_000, fit_subsegment: true, never_visited: true, li_unseen_days: 90, never_contacted: true, root_domain: true, sort: "revenue_desc" },
  },
  {
    slug: "ads-best-fit-saas-unreached",
    stage: "cold",
    section: "ads",
    title: "Best-fit SaaS we've never reached",
    why: "$10M–$200M SaaS, a band where B2B deals tend to concentrate. Never on our site, no LinkedIn impression in 90 days, never contacted.",
    angle: "Category-specific proof: a SaaS customer like them and the result they got.",
    who: "Marketing",
    channel: "Primer → LinkedIn + Meta awareness",
    primary: "primer",
    source: "HubSpot deal density by revenue band + Factors site + LinkedIn impressions + HubSpot",
    filters: { segment: "saas", revenue_min: 10_000_000, revenue_max: 200_000_000, never_visited: true, li_unseen_days: 90, never_contacted: true, root_domain: true, sort: "revenue_desc" },
  },
  {
    slug: "ads-linkedin-no-visit",
    stage: "seen",
    section: "ads",
    title: "Saw our LinkedIn ads, never visited",
    why: "20+ LinkedIn impressions in 90 days (above the median for non-visitors) and not one site visit. LinkedIn already knows them; the creative isn't landing.",
    angle: "Different channel, different hook: move them to Meta with a new message, and consider excluding them on LinkedIn to cut wasted frequency.",
    who: "Marketing",
    channel: "Primer → Meta with fresh creative; LinkedIn exclusion list from the LinkedIn download",
    primary: "primer",
    source: "Factors LinkedIn impressions by company, daily",
    filters: { li_seen_days: 90, li_impressions_min: 20, never_visited: true, sort: "li_impressions" },
  },
  {
    slug: "ads-lost-winback",
    stage: "talked",
    section: "ads",
    title: "Lost deals: stay in their feed",
    why: "Every lost deal except bad fits. Reps reach out at the come-back date or renewal; ads keep us in front of the whole team until then.",
    angle: "Answer the reason they said no. Split the full download by lost_reason: integration/feature shipped, switch proof for competitor losses, what changes at their size for 'too early'.",
    who: "Marketing",
    channel: "Primer → LinkedIn + Meta, a creative per real lost reason",
    primary: "primer",
    source: "Lost deals read with their recorded calls + rep notes, daily",
    filters: { lost_reason: LOST_REASONS.filter((r) => r !== "not_icp" && r !== "other"), root_domain: true, sort: "why_now" },
  },
  // Open deals: the rep talks to one or two people; these reach the rest of the committee.
  // crm_stage overrides the default exclusion, so these are the only plays that show open-deal accounts.
  {
    slug: "deal-buying-committee",
    stage: "deal",
    section: "ads",
    title: "Open deals: reach the rest of the buying committee",
    why: "The rep is talking to one or two people. Leadership, finance and whoever owns the tools weigh in too, and most of them have never heard of us.",
    angle: "Proof, not pitch: customers like them, what they say about us, and how fast setup was.",
    who: "Reps + Marketing",
    channel: "Primer → LinkedIn + Meta, buyer and leadership titles; tell the AE which ads are running so the deal and the ads tell one story",
    primary: "primer",
    source: "HubSpot open deals, daily",
    filters: { crm_stage: ["pipeline", "prospect"], sort: "why_now" },
  },
  {
    slug: "deal-vs-competitor",
    stage: "deal",
    section: "ads",
    title: "Open deals where we're replacing a competitor",
    why: "We know the tool they run today from a call or an earlier deal. Switching feels risky, so the committee needs to see that companies like them moved and it went fine.",
    angle: "Switch proof: a customer who left the same tool, the migration done for them, the matching comparison page.",
    who: "Reps + Marketing",
    channel: "Primer → LinkedIn + Meta with the comparison creative for their tool; the AE sends the matching switch story",
    primary: "primer",
    source: "HubSpot open deals + recorded calls, daily",
    filters: { crm_stage: ["pipeline", "prospect"], on_competitor: true, sort: "why_now" },
  },
];

// Page order, coldest first. Within a stage, the broadest list leads and the most timely one closes it.
const ORDER = [
  "ads-best-fit-ecom-unreached", "ads-best-fit-saas-unreached", "ads-new-stores-2m", "new-store-breakout", "audience-led-store",
  "money-title-hire", "champion-moved", "store-growing",
  "ads-linkedin-no-visit",
  "went-dark", "on-site-now", "pricing-or-comparison", "signed-up-never-booked",
  "ads-lost-winback", "on-a-competitor", "lost-to-manual", "lost-fixable", "stuck-without-a-team", "competitor-pain",
  "lost-revisit-due", "competitor-renewal", "lost-back-on-site", "integration-shipped",
  "deal-buying-committee", "deal-vs-competitor",
];
const BY_SLUG = new Map([...PLAYS, ...AD_PLAYS].map((p) => [p.slug, p]));
export const ALL_PLAYS: Play[] = [...ORDER.map((s) => BY_SLUG.get(s)!), ...[...BY_SLUG.values()].filter((p) => !ORDER.includes(p.slug))];

export const PLAY_BY_SLUG = new Map(ALL_PLAYS.map((p) => [p.slug, p]));
