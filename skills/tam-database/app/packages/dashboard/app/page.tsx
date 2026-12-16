import Link from "next/link";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { getTeamDb } from "@app/core";
import type { Provenance } from "@app/core/db/types";
import { LOST_REASONS, LOST_REASON_LABEL, PAIN_LABEL, PAIN_TAGS, type PainTag } from "@app/core/tam/call-taxonomy";
import { CRM_STAGE_LABEL, CRM_STAGES, DEFAULT_CRM_EXCLUDE } from "@app/core/tam/crm-lifecycle";
import { LOST_TO_VALUES } from "@app/core/tam/crm-deals";
import { COMPETITORS } from "@app/core/tam/fields";
import { lostToLabel, whyNow, type WhyNowRow } from "@app/core/tam/why-now";
import { crmExcluded, filtersToParams, type missingSummary, type ownerOptions, parseFilters, searchAccounts, type Filters } from "@app/core/tam/query";
import { cachedFilterOptions, cachedMissingSummary } from "@/lib/cached";

import { saveSegmentAction } from "@/app/actions";
import { DownloadDialog } from "@/components/download-dialog";
import { SortSelect } from "@/components/sort-select";
import { WhyNowBadges } from "@/components/why-now-badges";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { day, selectClass, usd } from "@/lib/format";

export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;

function toParams(sp: SP): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (v === undefined) continue;
    p.set(k, Array.isArray(v) ? v.join(",") : v);
  }
  return p;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

function YesNo({ name, value }: { name: string; value?: boolean }) {
  return (
    <select name={name} defaultValue={value === undefined ? "" : String(value)} className={selectClass}>
      <option value="">Any</option>
      <option value="true">Yes</option>
      <option value="false">No</option>
    </select>
  );
}

function SignalBadges({ row }: { row: { sig_new_leader: boolean | null; sig_website_visit: boolean | null; sig_store_lt_3y: boolean | null; signal_expires: Record<string, string>; provenance: Record<string, Provenance> } }) {
  const now = Date.now();
  // Why-now tags cover the new leader and store age; this keeps the TAM sheet's site-visit flag.
  const items: [string, boolean | null, string][] = [["Site visit", row.sig_website_visit, "sig_website_visit"]];
  return (
    <div className="flex flex-wrap gap-1">
      {items.map(([label, v, key]) => {
        if (v !== true) return null;
        const exp = row.signal_expires?.[key];
        const expired = exp && Date.parse(exp) < now;
        const asOf = row.provenance?.[key]?.at?.slice(0, 10);
        const dated = row.provenance?.[key]?.event;
        return (
          <Badge key={key} variant={expired ? "outline" : dated ? "success" : "secondary"} title={dated ? `event ${dated}` : `reported by source as of ${asOf}; no event date${exp ? `; counts until ${exp.slice(0, 10)}` : ""}`}>
            {label}
            {expired ? " · expired" : dated ? "" : " · reported"}
          </Badge>
        );
      })}
    </div>
  );
}

// "Only show" presets for the HubSpot lifecycle filter (crm_stage).
const CRM_ONLY: [string, string][] = [
  ["customer", "Customers"],
  ["prospect,pipeline", "Open deals (Prospect + Pipeline)"],
  ["pipeline", "Open qualified deals (Pipeline)"],
  ["lost", "Lost"],
  ["churned", "Churned"],
  ["disqualified", "Disqualified"],
  ["competitor", "Competitors"],
  ["identified,unknown", "In HubSpot, not engaged (Identified / Unknown)"],
  ["not_in_hubspot", "Not in HubSpot"],
];

// Filters the API still takes that the form no longer shows (handled by platform logic instead).
const LEGACY_KEYS = new Set([
  "industry", "country", "revenue_range", "store_age_min_years", "store_lt_3y_reported", "website_visit",
  "has_currency_selector", "has_pricing_page", "has_demo_cta", "has_signup_cta", "hit_any_signal",
  "target_subsegment", "missing", "ids", "min_visitors", "no_open_deal", "from_factors", "status",
  // Play-only filters (plays.ts): carried through when a play is opened and re-filtered.
  "renewal_stated", "on_competitor", "call_evaluated", "call_within_days", "added_within_days", "breakout", "money_hire_within_days", "champion", "followers_min", "audience_ratio_min", "root_domain",
  // Ad-audience filters
  "li_seen_days", "li_unseen_days", "li_impressions_min", "never_visited", "never_contacted", "fit_subsegment",
  // Not on the form; still in the API and the lost-revisit-due play.
  "lost_differs", "revisit_within_days", "integration_gap", "integration_shipped",
  // Top accounts page: stored why-now intent and reasons.
  "intent_min", "reason", "employees_max", "ecom_revenue_max",
  // Free sign-ups + product results, established-store growth, rep flags (play-only).
  "signup_within_days", "app_score_min", "app_flag", "store_growth", "flag", "flag_hide",
]);

// Checkbox order: the default-hidden stages first. "Other" (a stage newer than the map) stays API-only.
const CRM_CHOICES: (readonly [string, string])[] = [
  ...CRM_STAGES.filter((s) => s.slug !== "other").map((s) => [s.slug, s.label] as const),
  ["not_in_hubspot", "Not in HubSpot"],
];

function CrmBadge({ stage }: { stage: string | null }) {
  if (!stage || stage === "identified" || stage === "unknown") return null;
  const variant = stage === "customer" ? "success" : stage === "prospect" || stage === "pipeline" ? "warning" : "outline";
  return <Badge variant={variant} className="mt-1">{CRM_STAGE_LABEL.get(stage) ?? stage}</Badge>;
}

type Activity = { web_last_visit: Date | null; web_sessions_30d: number | null; app_last_seen: Date | null; last_high_intent_class: string | null; last_high_intent_at: Date | null; trend: string | null };

function ActivityCell({ row }: { row: Activity }) {
  if (!row.web_last_visit && !row.app_last_seen) return <span className="text-xs text-muted-foreground">—</span>;
  const recentHigh = row.last_high_intent_at && Date.now() - new Date(row.last_high_intent_at).getTime() < 30 * 86400000;
  return (
    <div className="flex flex-col gap-1">
      {row.web_last_visit && <span className="text-xs tabular-nums">Site {day(row.web_last_visit)} · {row.web_sessions_30d ?? 0} in 30d</span>}
      <div className="flex flex-wrap gap-1">
        {recentHigh && <Badge variant="success">{row.last_high_intent_class}</Badge>}
        {(row.trend === "surging" || row.trend === "new") && <Badge variant="success">{row.trend}</Badge>}
        {row.trend === "dark" && <Badge variant="outline">went dark</Badge>}
        {row.app_last_seen && <Badge variant="secondary" title={`last app use ${day(row.app_last_seen)}`}>app</Badge>}
      </div>
    </div>
  );
}

export default async function AccountsPage({ searchParams }: { searchParams: SP }) {
  const params = toParams(searchParams);
  const parsed = parseFilters(params);
  const page = Math.max(1, Number(searchParams.page ?? 1) || 1);
  const filters: Filters = parsed.ok ? parsed.filters : {};
  let data: Awaited<ReturnType<typeof searchAccounts>> | null = null;
  let gaps: Awaited<ReturnType<typeof missingSummary>> | null = null;
  let subsegments: string[] = [];
  let platforms: string[] = [];
  let owners: Awaited<ReturnType<typeof ownerOptions>> = [];
  let dbError: string | null = null;
  try {
    const db = getTeamDb();
    // The summary and the dropdown options are cached (lib/cached.ts); the list itself is always live.
    let options: Awaited<ReturnType<typeof cachedFilterOptions>>;
    [data, gaps, options] = await Promise.all([
      searchAccounts(db, filters, page, 50), cachedMissingSummary(JSON.stringify({ ...filters, sort: undefined })), cachedFilterOptions(),
    ]);
    ({ subsegments, platforms, owners } = options);
  } catch (e) {
    dbError = e instanceof Error ? e.message : "database unreachable";
  }
  const subsegmentValue = filters.subsegment?.join(",") ?? "";
  const platformValue = filters.platform?.join(",") ?? "";
  const PRIMARY = new Set(["q", "segment", "subsegment", "revenue_min", "revenue_max", "visited_within_days", "owner", "sort", "crm_stage", "crm_exclude", "not_contacted_days"]);
  // Still accepted (API, older saved segments) but no longer on the form: carried as hidden inputs so Apply keeps them.
  const legacy = [...filtersToParams(filters).entries()].filter(([k]) => LEGACY_KEYS.has(k));
  const hidden = new Set(crmExcluded(filters));
  const crmOnly = filters.crm_stage?.join(",") ?? "";
  const crmIsDefault = !crmOnly && filters.not_contacted_days === undefined && hidden.size === DEFAULT_CRM_EXCLUDE.length && DEFAULT_CRM_EXCLUDE.every((s) => hidden.has(s));
  const crmSummary = crmOnly
    ? `only ${(CRM_ONLY.find(([v]) => v === crmOnly)?.[1] ?? crmOnly).toLowerCase()}`
    : hidden.size ? `${hidden.size} stage${hidden.size === 1 ? "" : "s"} hidden` : "nothing hidden";
  const crmLabel = filters.not_contacted_days !== undefined ? `${crmSummary} · not contacted in ${filters.not_contacted_days}d` : crmSummary;
  const advancedCount = Object.entries(filters).filter(([k, v]) => v !== undefined && !PRIMARY.has(k)).length;
  const qs = filtersToParams(filters).toString();
  const competitorValue = filters.competitor?.join(",") ?? "";
  const competitorChoices = ["", COMPETITORS.join(","), ...COMPETITORS];
  const lostToValue = filters.lost_to?.join(",") ?? "";
  const lostToChoices = ["", "any", COMPETITORS.join(","), ...LOST_TO_VALUES];
  const lostReasonValue = filters.lost_reason?.join(",") ?? "";
  const lostReasonChoices = ["", "any", "winback", ...LOST_REASONS];
  const painValue = filters.pain?.join(",") ?? "";
  const now = Date.now();
  const pageLink = (p: number) => `/?${new URLSearchParams({ ...Object.fromEntries(filtersToParams(filters)), page: String(p) }).toString()}`;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Accounts</h1>
        <p className="text-sm text-muted-foreground">
          The shared TAM. Everything here is already in the database — reading or exporting never calls a paid provider.
          Missing or stale values are shown as gaps; ask an admin to refresh them from the account page.{" "}
          <Link href="/plays" className="underline">Start from a play</Link> for ready-made lists.
        </p>
      </div>

      {!parsed.ok && (
        <Alert variant="destructive">
          <TriangleAlert className="h-4 w-4" />
          <AlertTitle>Filter not understood</AlertTitle>
          <AlertDescription>{parsed.error}</AlertDescription>
        </Alert>
      )}
      {dbError && (
        <Alert variant="destructive">
          <TriangleAlert className="h-4 w-4" />
          <AlertTitle>Database not reachable</AlertTitle>
          <AlertDescription>{dbError}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent className="pt-6">
          <form method="get">
            <Collapsible defaultOpen={advancedCount > 0} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Search (domain or name)"><Input name="q" defaultValue={filters.q} placeholder="brand.com" /></Field>
                <Field label="Segment">
                  <select name="segment" defaultValue={filters.segment ?? ""} className={selectClass}>
                    <option value="">All</option>
                    <option value="ecommerce">E-commerce</option>
                    <option value="saas">SaaS</option>
                  </select>
                </Field>
                <Field label="E-comm sub-segment">
                  <select name="subsegment" defaultValue={subsegmentValue} className={selectClass}>
                    <option value="">All</option>
                    {subsegmentValue && !subsegments.includes(subsegmentValue) && <option value={subsegmentValue}>{subsegmentValue}</option>}
                    {subsegments.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </Field>
                <Field label="Revenue (annual USD)">
                  <div className="flex items-center gap-2">
                    <Input name="revenue_min" type="number" defaultValue={filters.revenue_min} placeholder="Min" aria-label="Revenue min" />
                    <span className="text-muted-foreground">–</span>
                    <Input name="revenue_max" type="number" defaultValue={filters.revenue_max} placeholder="Max" aria-label="Revenue max" />
                  </div>
                </Field>
                <Field label="Visited our site">
                  <select name="visited_within_days" defaultValue={filters.visited_within_days ?? ""} className={selectClass}>
                    <option value="">Any</option>
                    {[7, 14, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
                    <option value="365">Last 12 months</option>
                  </select>
                </Field>
                <Field label="Company owner (HubSpot)">
                  <select name="owner" defaultValue={filters.owner ?? ""} className={selectClass}>
                    <option value="">Any owner</option>
                    <option value="not_ae">Not owned by an AE</option>
                    <option value="none">No owner</option>
                    <option value="ae">Owned by an AE</option>
                    {owners.some((o) => o.is_ae) && (
                      <optgroup label="AEs · TAM accounts owned">
                        {owners.filter((o) => o.is_ae).map((o) => <option key={o.owner_id} value={o.owner_id}>{o.name ?? o.email} · {o.accounts.toLocaleString()}</option>)}
                      </optgroup>
                    )}
                    <optgroup label="Other owners">
                      {owners.filter((o) => !o.is_ae).map((o) => <option key={o.owner_id} value={o.owner_id}>{o.name ?? o.email}{o.active ? "" : " (inactive)"} · {o.accounts.toLocaleString()}</option>)}
                    </optgroup>
                  </select>
                </Field>
                <div className="hidden lg:block" />
                <div className="flex items-end gap-2">
                  <Button type="submit">Apply</Button>
                  <Button type="button" variant="outline" asChild><Link href="/">Reset</Link></Button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" className="group -ml-3">
                    <ChevronDown className="transition-transform group-data-[state=open]:rotate-180" />
                    More options{advancedCount > 0 ? ` (${advancedCount} active)` : ""}
                  </Button>
                </CollapsibleTrigger>
                {/* Its own collapsible; `contents` lets the panel wrap onto a full-width line below the triggers. */}
                <Collapsible defaultOpen={!crmIsDefault} className="contents">
                  <CollapsibleTrigger asChild>
                    <Button type="button" variant="ghost" size="sm" className="group">
                      <ChevronDown className="transition-transform group-data-[state=open]:rotate-180" />
                      HubSpot company properties
                      <span className="font-normal text-muted-foreground">· {crmLabel}</span>
                    </Button>
                  </CollapsibleTrigger>
                  <p className="ml-auto text-xs text-muted-foreground">Accounts with only a revenue band (most SaaS) match the revenue range when the band overlaps.</p>
                  {/* Force-mounted so the default exclusions still submit while collapsed. */}
                  <CollapsibleContent forceMount className="order-last basis-full data-[state=closed]:hidden">
                    <div className="grid gap-3 pb-2 lg:grid-cols-[1fr_14rem_14rem]">
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground">
                          Hide lifecycle stages{crmOnly ? " (ignored while “Only show” is set)" : ""}
                        </Label>
                        {/* Always sent, so unchecking every box means "hide nothing" rather than falling back to the default. */}
                        <input type="hidden" name="crm_exclude" value="none" />
                        <div className="flex flex-wrap gap-x-4 gap-y-2">
                          {CRM_CHOICES.map(([slug, label]) => (
                            <label key={slug} className="flex items-center gap-1.5 text-sm">
                              <Checkbox name="crm_exclude" value={slug} defaultChecked={hidden.has(slug)} />
                              {label}
                            </label>
                          ))}
                        </div>
                      </div>
                      <Field label="Only show">
                        <select name="crm_stage" defaultValue={crmOnly} className={selectClass}>
                          <option value="">Everything not hidden</option>
                          {crmOnly && !CRM_ONLY.some(([v]) => v === crmOnly) && <option value={crmOnly}>{crmOnly}</option>}
                          {CRM_ONLY.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                        </select>
                      </Field>
                      <Field label="Not contacted in">
                        <select name="not_contacted_days" defaultValue={filters.not_contacted_days ?? ""} className={selectClass}>
                          <option value="">Any</option>
                          {filters.not_contacted_days !== undefined && ![30, 60, 90, 180, 365].includes(filters.not_contacted_days) && (
                            <option value={filters.not_contacted_days}>{filters.not_contacted_days} days</option>
                          )}
                          {[30, 60, 90, 180].map((d) => <option key={d} value={d}>{d}+ days (or never)</option>)}
                          <option value="365">12+ months (or never)</option>
                        </select>
                      </Field>
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </div>
              {/* Force-mounted so collapsed filters still submit with the form. */}
              <CollapsibleContent forceMount className="space-y-3 data-[state=closed]:hidden">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <Field label="Viewed on our site (visit window)">
                    <select name="viewed" defaultValue={filters.viewed?.join(",") ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      <option value="pricing,demo,compare,signup">Any high-intent page</option>
                      <option value="pricing">Pricing</option>
                      <option value="demo">Demo</option>
                      <option value="compare,compare_ad">Comparison (page or ad)</option>
                      <option value="signup">Sign-up</option>
                      <option value="prospect_guide">Prospect guide</option>
                      <option value="integrations">Integrations</option>
                    </select>
                  </Field>
                  <Field label="Activity trend">
                    <select name="trend" defaultValue={filters.trend?.join(",") ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      <option value="surging,new">Surging or new</option>
                      <option value="steady">Active</option>
                      <option value="cooling">Cooling</option>
                      <option value="dark">Went dark</option>
                    </select>
                  </Field>
                  <Field label="Used our app">
                    <select name="app_within_days" defaultValue={filters.app_within_days ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {filters.app_within_days !== undefined && ![30, 90, 365].includes(filters.app_within_days) && <option value={filters.app_within_days}>Last {filters.app_within_days} days</option>}
                      <option value="30">Last 30 days</option>
                      <option value="90">Last 90 days</option>
                      <option value="365">Last 12 months</option>
                    </select>
                  </Field>
                  <Field label="Found automatically by">
                    <select name="found_by" defaultValue={filters.found_by?.join(",") ?? ""} className={selectClass}>
                      <option value="">Any (incl. TAM sheet)</option>
                      <option value="factors,hubspot,storeleads_new,funding,champion,sales_call">Any automatic source</option>
                      <option value="factors">Factors website visit</option>
                      <option value="hubspot">HubSpot (not in TAM sheet)</option>
                      <option value="storeleads_new">Store Leads new store</option>
                      <option value="funding">Funding announcement</option>
                      <option value="champion">Customer champion moved here</option>
                      <option value="sales_call">Sales call (not in TAM sheet)</option>
                    </select>
                  </Field>
                  <Field label="Raised money">
                    <select name="raised_within_days" defaultValue={filters.raised_within_days ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {filters.raised_within_days !== undefined && ![90, 180, 365].includes(filters.raised_within_days) && <option value={filters.raised_within_days}>Last {filters.raised_within_days} days</option>}
                      <option value="90">Last 3 months</option>
                      <option value="180">Last 6 months</option>
                      <option value="365">Last 12 months</option>
                    </select>
                  </Field>
                  <Field label="Headcount growth (12 mo)">
                    <select name="headcount_growth_min" defaultValue={filters.headcount_growth_min ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      <option value="0.1">+10% or more</option>
                      <option value="0.2">+20% or more</option>
                      <option value="0.5">+50% or more</option>
                    </select>
                  </Field>
                  <Field label="Buyer team">
                    <select name="buyer_team_max" defaultValue={filters.buyer_team_max ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      <option value="0">None yet</option>
                      <option value="1">0–1 people</option>
                      <option value="3">3 or fewer</option>
                    </select>
                  </Field>
                  <Field label="New leader">
                    <select name="new_leader" defaultValue={filters.new_leader ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {filters.new_leader && filters.new_leader !== "any" && <option value={filters.new_leader}>Yes ({filters.new_leader} only)</option>}
                      <option value="any">Yes, last 3 months</option>
                    </select>
                  </Field>
                  <Field label="Platform">
                    <select name="platform" defaultValue={platformValue} className={selectClass}>
                      <option value="">Any</option>
                      {platformValue && !platforms.includes(platformValue) && <option value={platformValue}>{platformValue}</option>}
                      {platforms.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </Field>
                  <Field label="Store age">
                    <select name="store_age_max_years" defaultValue={filters.store_age_max_years ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {filters.store_age_max_years !== undefined && ![1, 2, 3, 5].includes(filters.store_age_max_years) && <option value={filters.store_age_max_years}>Under {filters.store_age_max_years} years</option>}
                      <option value="1">Under 1 year</option>
                      <option value="2">Under 2 years</option>
                      <option value="3">Under 3 years</option>
                      <option value="5">Under 5 years</option>
                    </select>
                  </Field>
                  <Field label="Sells internationally">
                    <select name="intl" defaultValue={filters.intl ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      <option value="currency">Currency selector</option>
                    </select>
                  </Field>
                  <Field label="SaaS motion">
                    <select name="saas_motion" defaultValue={filters.saas_motion ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      <option value="demo">Sales-led (demo CTA)</option>
                      <option value="signup">Self-serve (sign-up CTA)</option>
                      <option value="pricing">Public pricing page</option>
                    </select>
                  </Field>
                  <Field label="HQ state (comma list)"><Input name="state" defaultValue={filters.state?.join(",")} placeholder="CA, NY" /></Field>
                  <Field label="Uses a competitor">
                    <select name="competitor" defaultValue={filters.competitor?.join(",") ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {competitorValue && !competitorChoices.includes(competitorValue) && <option value={competitorValue}>{competitorValue}</option>}
                      <option value={COMPETITORS.join(",")}>Any competitor</option>
                      {COMPETITORS.map((c) => <option key={c} value={c}>{lostToLabel(c)}</option>)}
                    </select>
                  </Field>
                  <Field label="Lost a deal to">
                    <select name="lost_to" defaultValue={filters.lost_to?.join(",") ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {lostToValue && !lostToChoices.includes(lostToValue) && <option value={lostToValue}>{lostToValue}</option>}
                      <option value="any">Anything we track</option>
                      <option value={COMPETITORS.join(",")}>A competitor</option>
                      {LOST_TO_VALUES.map((c) => <option key={c} value={c}>{lostToLabel(c)}</option>)}
                    </select>
                  </Field>
                  <Field label="Real lost reason">
                    <select name="lost_reason" defaultValue={filters.lost_reason?.join(",") ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {lostReasonValue && !lostReasonChoices.includes(lostReasonValue) && <option value={lostReasonValue}>{lostReasonValue}</option>}
                      <option value="any">Any lost deal</option>
                      <option value="winback">Worth a win-back</option>
                      {LOST_REASONS.map((r) => <option key={r} value={r}>{LOST_REASON_LABEL[r]}</option>)}
                    </select>
                  </Field>
                  <Field label="Pain on their calls">
                    <select name="pain" defaultValue={filters.pain?.join(",") ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {painValue && !PAIN_TAGS.includes(painValue as PainTag) && <option value={painValue}>{painValue}</option>}
                      {PAIN_TAGS.map((t) => <option key={t} value={t}>{PAIN_LABEL[t]}</option>)}
                    </select>
                  </Field>
                  <Field label="Competitor renewal">
                    <select name="renewal_within_days" defaultValue={filters.renewal_within_days ?? ""} className={selectClass}>
                      <option value="">Any</option>
                      {filters.renewal_within_days !== undefined && ![30, 60, 90, 180].includes(filters.renewal_within_days) && <option value={filters.renewal_within_days}>Next {filters.renewal_within_days} days</option>}
                      {[30, 60, 90, 180].map((d) => <option key={d} value={d}>Next {d} days</option>)}
                    </select>
                  </Field>
                </div>
                {legacy.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Also applied from the link or saved segment: {legacy.map(([k]) => k).join(", ")}.{" "}
                    <Link href={`/?${new URLSearchParams([...filtersToParams(filters).entries()].filter(([k]) => !LEGACY_KEYS.has(k))).toString()}`} className="underline">Remove</Link>
                  </p>
                )}
                {legacy.map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
              </CollapsibleContent>
            </Collapsible>
            {filters.sort && <input type="hidden" name="sort" value={filters.sort} />}
          </form>
        </CardContent>
      </Card>

      {data && gaps && (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Matching accounts</CardDescription>
                <CardTitle className="text-3xl tabular-nums">{data.total.toLocaleString()}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">Query {data.ms} ms</CardContent>
            </Card>
            <Card className="md:col-span-2">
              <CardHeader className="pb-2">
                <CardDescription>Gaps in this result (not auto-filled)</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2 text-sm">
                <Badge variant="outline">Revenue missing: {gaps.revenue.toLocaleString()}</Badge>
                <Badge variant="outline">Store date missing: {gaps.store_created_date.toLocaleString()}</Badge>
                <Badge variant="outline">Platform missing: {gaps.platform.toLocaleString()}</Badge>
                <Badge variant="outline">Competitor tech unchecked: {gaps.competitor_tech_unchecked.toLocaleString()}</Badge>
                <Badge variant="outline">New-leader unknown: {gaps.new_leader_unknown.toLocaleString()}</Badge>
                <Badge variant="outline">Site-visit unknown: {gaps.website_visit_unknown.toLocaleString()}</Badge>
                <Badge variant="warning">Expired signal flags: {gaps.expired_signal_flags.toLocaleString()}</Badge>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
              <div>
                <CardTitle className="text-base">Results</CardTitle>
                <CardDescription>
                  Page {data.page} of {pages.toLocaleString()} · 50 per page
                </CardDescription>
              </div>
              <div className="flex flex-col gap-2 md:flex-row md:items-end">
                <SortSelect value={filters.sort ?? "revenue_desc"} />
                <DownloadDialog qs={qs} count={data.total} />
                <form action={saveSegmentAction} className="flex flex-col gap-2 md:flex-row md:items-end">
                  <input type="hidden" name="filters" value={qs} />
                  <Input name="name" placeholder="Segment name" required className="md:w-44" />
                  <Button type="submit" variant="secondary">Save segment</Button>
                </form>
              </div>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Account</TableHead>
                    <TableHead>Segment</TableHead>
                    <TableHead>Owner</TableHead>
                    <TableHead>Platform</TableHead>
                    <TableHead className="text-right">Revenue (est.)</TableHead>
                    <TableHead>Store created</TableHead>
                    <TableHead>Site activity</TableHead>
                    <TableHead>Why now</TableHead>
                    <TableHead>Competitor tech</TableHead>
                    <TableHead>Updated</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={10} className="py-10 text-center text-sm text-muted-foreground">
                        No accounts match. If the filter needs data we don&apos;t have yet (e.g. competitor tech), the gap counts above show how much is unknown.
                      </TableCell>
                    </TableRow>
                  ) : (
                    data.rows.map((r) => {
                      const tech = Object.entries(r.competitor_tech ?? {}).filter(([, v]) => v === "likely" || v === "confirmed");
                      return (
                        <TableRow key={r.id}>
                          <TableCell>
                            <Link href={`/accounts/${r.id}`} className="font-medium hover:underline">{r.name ?? r.domain}</Link>
                            <div className="text-xs text-muted-foreground">{r.domain} · #{r.id}</div>
                            <CrmBadge stage={r.crm_lifecycle} />
                          </TableCell>
                          <TableCell>
                            <div className="text-sm">{r.tam_segment ?? "—"}</div>
                            <div className="text-xs text-muted-foreground">{r.ecom_subsegment ?? ""}</div>
                          </TableCell>
                          <TableCell>
                            {r.owner_name ? <div className="text-sm">{r.owner_name}</div> : <span className="text-xs text-muted-foreground">—</span>}
                            {r.owner_is_ae && <Badge variant="secondary" className="mt-1">AE</Badge>}
                          </TableCell>
                          <TableCell>{r.platform ?? "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {usd(r.revenue_annual_usd)}
                            <div className="text-xs text-muted-foreground">{r.revenue_range ?? ""}</div>
                          </TableCell>
                          <TableCell className="tabular-nums">{day(r.store_created_date)}</TableCell>
                          <TableCell><ActivityCell row={r as unknown as Activity} /></TableCell>
                          <TableCell className="max-w-64">
                            <div className="space-y-1">
                              <WhyNowBadges tags={whyNow(r as unknown as WhyNowRow, now)} />
                              <SignalBadges row={r as never} />
                            </div>
                          </TableCell>
                          <TableCell>
                            {tech.length ? tech.map(([c, s]) => <Badge key={c} variant={s === "confirmed" ? "destructive" : "warning"} className="mr-1">{lostToLabel(c)} · {s}</Badge>) : <span className="text-xs text-muted-foreground">{Object.keys(r.competitor_tech ?? {}).length ? "none detected" : "unchecked"}</span>}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{day(r.updated_at)}</TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
              <div className="mt-4 flex items-center justify-between text-sm">
                {data.page > 1 ? <Link className="hover:underline" href={pageLink(data.page - 1)}>← Previous</Link> : <span />}
                {data.page < pages ? <Link className="hover:underline" href={pageLink(data.page + 1)}>Next →</Link> : <span />}
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
