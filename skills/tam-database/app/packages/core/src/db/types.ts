import type { ColumnType, Generated, JSONColumnType } from "kysely";

// The single source of truth for table types — dashboard pages and jobs both
// query through this. Add a row type per migration (plugins do this too).
// (Applied migrations are tracked in kysely's own kysely_migration table,
// which is intentionally not part of this schema.)

type Json = ColumnType<unknown, string, string>;
type Ts = ColumnType<Date, Date | string | undefined, Date | string>;
type Num = ColumnType<string, number | string, number | string>; // pg numeric → string

export interface ImportsTable {
  id: Generated<string>;
  source_name: string;
  source_kind: string;
  profile: string;
  mapping_version: number;
  file_name: string;
  file_bytes: ColumnType<string, number, number>;
  checksum_sha256: string;
  storage_key: string | null;
  as_of: ColumnType<Date, string, string>;
  status: Generated<string>;
  total_rows: number | null;
  processed_rows: Generated<number>;
  counts: JSONColumnType<Record<string, number>>;
  header_map: JSONColumnType<Record<string, string>>;
  unmapped_columns: JSONColumnType<string[]>;
  error: string | null;
  started_at: Generated<Date>;
  finished_at: Date | null;
}

export interface AccountsTable {
  id: Generated<string>;
  domain: string;
  aliases: Generated<string[]>;
  hosted_store: Generated<boolean>;
  name: string | null;
  linkedin_url: string | null;
  instagram_url: string | null;
  instagram_followers: string | null;
  employee_range: string | null;
  hq_city: string | null;
  hq_state: string | null;
  hq_country: string | null;
  founded_year_est: number | null;
  tam_segment: string | null;
  industry: string | null;
  ecom_subsegment: string | null;
  target_subsegment: string | null;
  tam_source: string | null;
  platform: string | null;
  store_created_date: Date | null;
  product_count: number | null;
  revenue_range: string | null;
  revenue_annual_usd: string | null;
  sig_new_leader: boolean | null; // a buyer-team leader started recently (imported flag)
  sig_website_visit: boolean | null;
  sig_store_lt_3y: boolean | null;
  hit_any_signal: boolean | null;
  signals_hit: unknown;
  signal_type: string | null;
  has_currency_selector: boolean | null;
  currencies: unknown;
  website_checked: string | null;
  has_pricing_page: boolean | null;
  has_signup_cta: boolean | null;
  has_demo_cta: boolean | null;
  has_app_store_links: boolean | null;
  crm_company_id: string | null;
  crm_status: string | null;
  crm_lifecycle: string | null; // HubSpot lifecycle stage slug (crm-lifecycle.ts), synced daily
  crm_last_contacted: Ts | null; // HubSpot notes_last_contacted, newest across matched companies, synced daily
  crm_owner_id: string | null; // HubSpot company owner (crm_owners), synced daily
  opener_text: string | null; // model-written opening line (openers.ts); brief.ts falls back to rules when null or stale
  opener_tier: string | null; // engaged | signal
  opener_fact: string | null;
  opener_model: string | null;
  opener_at: Ts | null;
  crm_lost_to: string | null; // competitor (or manual / in_house / agency) on the latest closed-lost deal (crm-deals.ts), synced daily
  crm_lost_at: Date | null; // when that deal entered closed-lost
  crm_competitor_renewal: Date | null; // rep-entered competitor contract renewal date
  competitor_tech: Generated<Record<string, string>>;
  signal_expires: Generated<Record<string, string>>;
  provenance: Generated<Record<string, Provenance>>;
  first_import_id: string | null;
  last_import_id: string | null;
  tam_status: Generated<string>; // active | candidate | rejected | alias (alias = subdomain rolled up to alias_of; subdomains.ts)
  alias_of: string | null; // accounts.id of the brand account this subdomain rolls up to (migration 0016)
  why_now_score: number | null; // stored sum of why-now weights (migration 0017, priority.ts refreshWhyNow)
  why_now_intent: number | null; // same, without background-only weights (competitor scan, store age, headcount, intl)
  why_now_keys: string[] | null; // WHY_NOW_WEIGHTS keys the account earns
  why_now_at: Date | null;
  revenue_sort: Generated<string | null>; // generated: USD estimate, else the band's lower bound (migration 0017)
  latest_funding_stage: string | null;
  latest_funding_date: Date | null;
  total_funding_usd: string | null;
  headcount_growth_6m: string | null;
  headcount_growth_12m: string | null;
  buyer_team_size: number | null; // Apollo departmental headcount of the buyer's teams (company.json buyer_departments)
  // call intel (call-intel.ts, migration 0011)
  call_tool: string | null;
  call_tool_at: Date | null;
  call_renewal: Date | null;
  call_renewal_basis: string | null; // stated | estimated
  call_evaluating: string[] | null;
  call_pains: string[] | null;
  call_trigger: string | null;
  call_quote: string | null;
  call_last_at: Date | null;
  // real lost reason + pain tags (call-intel.ts, migration 0014)
  lost_reason: string | null; // LOST_REASONS
  lost_reason_detail: string | null;
  lost_reason_rep: string | null; // the rep's picklist value, as entered
  lost_reason_differs: boolean | null;
  lost_reason_basis: string | null; // call | rep_note | picklist
  lost_reason_to: string | null;
  lost_reason_at: Date | null;
  lost_revisit: Date | null;
  lost_revisit_when: string | null;
  call_pain_tags: string[] | null; // PAIN_TAGS
  // integration gaps (integrations.ts, migration 0015)
  integration_gaps: Generated<string[]>; // slugs of integrations they asked for
  integration_gap_at: Date | null;
  // new-store growth (store-signals.ts)
  store_plan: string | null;
  store_plan_changed_at: Date | null;
  store_tags: string[] | null;
  store_visits: number | null;
  store_visits_growth: string | null;
  social_followers_max: number | null;
  store_breakout: string[] | null;
  store_checked_at: Ts | null;
  // money-title hires + moved champions (money-titles.ts)
  money_hire_name: string | null;
  money_hire_title: string | null;
  money_hire_start: Date | null;
  money_titles_checked_at: Ts | null;
  champion_name: string | null;
  champion_title: string | null;
  champion_from: string | null;
  champion_start: Date | null;
  // fresher data and rep flags (migration 0022)
  store_growth: string[] | null; // established-store growth reasons (store-refresh.ts): traffic jump, Shopify Plus upgrade, re-platform, trending
  store_growth_at: Ts | null;
  store_state: string | null; // Store Leads state (Active, Inactive, …) at the last check
  founders_checked_at: Ts | null; // founder / owner sweep for $2–10M ecom (contacts-refresh.ts)
  contacts_checked_at: Ts | null; // monthly "still there?" check of this account's contacts (contacts-refresh.ts)
  signup_at: Ts | null; // latest free sign-up form submission from someone at this account (signups.ts)
  signup_name: string | null;
  signup_email: string | null;
  signup_title: string | null;
  app_score: number | null; // a number the product wrote on the signup's HubSpot contact (clients/hubspot.json signup_fields.score)
  app_flag: boolean | null; // a yes/no the product wrote on the contact (signup_fields.flag)
  app_integration: string | null; // integration they connected in the product (signup_fields.integration)
  rep_flag: string | null; // bad_fit | wrong_data | not_now (flags.ts)
  rep_flag_at: Ts | null;
  rep_flag_by: string | null;
  rep_flag_note: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StoreSnapshotsTable {
  account_id: string;
  day: ColumnType<Date, string, string>;
  visits: number | null;
  sales_usd: ColumnType<string | null, number | null, number | null>;
  platform: string | null;
  plan: string | null;
}

export interface ContactDeparturesTable {
  id: Generated<string>;
  account_id: string;
  full_name: string | null;
  title: string | null;
  work_email: string | null;
  linkedin_url: string;
  new_employer: string | null;
  new_domain: string | null;
  new_title: string | null;
  detected_at: Generated<Date>;
}

export interface AccountFlagsTable {
  id: Generated<string>;
  account_id: string;
  flag: string;
  note: string | null;
  by: string;
  created_at: Generated<Date>;
  cleared_at: Ts | null;
  cleared_by: string | null;
}

export interface CallExtractionsTable {
  id: Generated<string>;
  source: string;
  source_id: string;
  text_hash: string;
  occurred_at: Ts;
  company_ids: Generated<string[]>;
  domains: Generated<string[]>;
  account_ids: Generated<string[]>;
  result: Json | null;
  status: Generated<string>;
  error: string | null;
  model: string | null;
  usd: Num | null;
  extracted_at: Ts | null;
}

export interface ChampionMovesTable {
  linkedin_url: string;
  full_name: string | null;
  old_title: string | null;
  old_company_id: string | null;
  old_company_name: string | null;
  old_domain: string | null;
  new_domain: string | null;
  new_company_name: string | null;
  new_title: string | null;
  new_start: ColumnType<Date | null, string | null, string | null>;
  work_email: string | null;
  account_id: string | null;
  status: string;
  checked_at: Ts;
  detected_at: Ts | null;
}

export interface Provenance {
  obs: number;
  src: string;
  kind: string;
  at: string;
  event: string | null;
  basis: string;
  exp: string | null;
}

export interface SourceRowsTable {
  id: Generated<string>;
  import_id: string;
  row_number: number;
  raw: Json;
  domain_raw: string | null;
  domain_norm: string | null;
  account_id: string | null;
  result: string;
  reason: string | null;
  warnings: Json | null;
  review_status: string | null;
  review_note: string | null;
}

export interface ObservationsTable {
  id: Generated<string>;
  account_id: string;
  field_key: string;
  value: Json;
  source_kind: string;
  source_name: string;
  precedence: number;
  observed_at: Ts;
  event_date: ColumnType<Date | null, string | null | undefined, string | null>;
  date_basis: string;
  expires_at: ColumnType<Date | null, string | Date | null | undefined, string | Date | null>;
  source_row_id: string | null;
  provider_run_id: string | null;
  source_url: string | null;
  confidence: string | null;
  method: string | null;
  evidence: Json | null;
  status: Generated<string>;
  created_at: Generated<Date>;
}

export interface FieldDefinitionsTable {
  key: string;
  label: string;
  type: string;
  column_name: string | null;
  field_group: string;
  meaning: string;
  units: string | null;
  allowed_values: Json | null;
  kind: string;
  freshness_days: number | null;
  window_days: number | null;
  date_basis: string;
  source_precedence: string;
  version: number;
  updated_at: Generated<Date>;
}

export interface SegmentsTable {
  id: Generated<string>;
  slug: string;
  name: string;
  description: string | null;
  filters: Json;
  version: Generated<number>;
  created_by: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SegmentVersionsTable {
  segment_id: string;
  version: number;
  filters: Json;
  created_by: string;
  created_at: Generated<Date>;
}

export interface ExportsTable {
  id: Generated<string>;
  segment_id: string | null;
  segment_version: number | null;
  filters: Json;
  account_ids: ColumnType<string[], string[], string[]>;
  row_count: number;
  truncated: Generated<boolean>;
  requested_by: string;
  created_at: Generated<Date>;
}

export interface RefreshRequestsTable {
  id: Generated<string>;
  account_ids: ColumnType<string[], string[], string[]>;
  fields: string[];
  requested_by: string;
  note: string | null;
  status: Generated<string>; // open (legacy admin ask) | queued | running | done | partial | failed
  api_key_id: ColumnType<string | null, string | null | undefined, string | null>; // read-API key that filed it (migration 0023)
  job_id: string | null;
  request_text: string | null;
  plan: Json | null;
  result: Json | null;
  est_usd: string | null;
  cost_usd: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  error: string | null;
  created_at: Generated<Date>;
}

export interface SpendApprovalsTable {
  id: Generated<string>;
  stage: string;
  scope: Json;
  est_usd: Num;
  cap_usd: Num;
  approved_by: string;
  approval_text: string;
  approved_at: Generated<Date>;
}

export interface EnrichmentJobsTable {
  id: Generated<string>;
  status: Generated<string>;
  stage: Generated<string>;
  account_ids: ColumnType<string[], string[], string[]>;
  groups: string[];
  plan: Json;
  est_usd: Num;
  max_usd: Num;
  cap_usd: Num | null;
  approval_id: string | null;
  refresh_request_id: string | null;
  created_by: string;
  created_at: Generated<Date>;
  started_at: Date | null;
  finished_at: Date | null;
  report: Json | null;
}

export interface ProviderRunsTable {
  id: Generated<string>;
  work_key: string;
  account_id: string | null; // null only for lookups that run before an account exists (funding-feed name search)
  adapter: string;
  tool_id: string;
  input: Json;
  input_version: number;
  idempotency_key: string;
  run_id: string | null;
  status: string;
  first_job_id: string | null;
  est_usd: Num;
  max_usd: Num;
  billed_usd: Num | null;
  billing_settled: Generated<boolean>;
  result: Json | null;
  parse_summary: Json | null;
  error: string | null;
  attempts: Generated<number>;
  created_at: Generated<Date>;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface EnrichmentJobItemsTable {
  id: Generated<string>;
  job_id: string;
  account_id: string;
  adapter: string | null;
  groups: string[];
  decision: string;
  provider_run_id: string | null;
  outcome: string | null;
  est_usd: Num;
  max_usd: Num;
}

export interface SpendLimitsTable {
  scope: string;
  cap_usd: Num;
  set_by: string;
  set_at: Generated<Date>;
}

export interface CrmOwnersTable {
  owner_id: string;
  name: string | null;
  email: string | null;
  active: Generated<boolean>;
  team_ids: Generated<string[]>;
  is_ae: Generated<boolean>; // active and on an AE team (crm-lifecycle.ts aeConfig)
  updated_at: Generated<Date>;
}

export interface AppSettingsTable {
  key: string;
  value: Json;
  updated_at: Generated<Date>;
}

export interface ContactsTable {
  id: Generated<string>;
  account_id: string;
  full_name: string | null;
  title: string | null;
  role_bucket: string | null;
  work_email: string | null;
  linkedin_url: string | null;
  source: string;
  provider_run_id: string | null;
  email_status: string | null;
  email_verified_at: Date | null;
  employment_start: Date | null;
  employment_start_basis: string | null;
  checked_at: Ts | null; // last time GetLeads confirmed they still work here (contacts-refresh.ts)
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SpendReservationsTable {
  id: Generated<string>;
  purpose: string;
  max_usd: Num;
  created_at: Generated<Date>;
}

export interface ApiKeysTable {
  id: Generated<string>;
  name: string;
  role: string;
  key_prefix: string;
  key_hash: string;
  created_by: string;
  created_at: Generated<Date>;
  revoked_at: Date | null;
  expires_at: Ts | null; // null = never (migration 0023)
  last_used_at: Ts | null; // written at most once a minute
  scopes: Generated<string[]>; // contacts | customers (apikeys.ts API_SCOPES)
}

export interface FactorsReportDaysTable {
  day: ColumnType<string, string, string>; // YYYY-MM-DD (ET)
  rows: number;
  sessions: number;
  domains: number;
  storage_key: string | null;
  ingested_at: Generated<Date>;
}

export interface FactorsReportRowsTable {
  day: ColumnType<string, string, string>;
  domain: string;
  surface: string;
  landing_url: string;
  page_class: string;
  channel: string | null;
  sessions: number;
  seconds: Num;
}

export interface WebEventsTable {
  event_id: string;
  domain: string;
  ts: Ts;
  kind: string;
  surface: string;
  path: string | null;
  page_class: string;
  channel: string | null;
  seconds: Num | null;
  page_count: number | null;
  visitor: string | null;
  known_visitor: Generated<boolean>;
}

export interface FactorsDomainsTable {
  domain: string;
  account_id: string | null;
  first_seen: ColumnType<string | null, string | null | undefined, string | null>;
  last_seen: ColumnType<string | null, string | null | undefined, string | null>;
  journey_status: string | null;
  journey_through: Ts | null;
  journey_checked_at: Ts | null;
  web_first_visit: Date | null;
  web_last_visit: Date | null;
  web_sessions_7d: Generated<number>;
  web_sessions_30d: Generated<number>;
  web_sessions_90d: Generated<number>;
  web_active_days_30d: Generated<number>;
  web_seconds_30d: Generated<string>;
  app_first_seen: Date | null;
  app_last_seen: Date | null;
  app_sessions_30d: Generated<number>;
  last_high_intent_at: Date | null;
  last_high_intent_class: string | null;
  pages_30d: Generated<Record<string, number>>;
  top_page_30d: string | null;
  first_channel: string | null;
  last_channel: string | null;
  visitors_90d: Generated<number>;
  known_visitors_90d: Generated<number>;
  forms_90d: Generated<number>;
  trend: string | null;
  intent_score: Generated<string>;
  quality: Generated<string>;
  crm_lifecycle: string | null;
  crm_last_contacted: Ts | null;
  crm_open_deals: number | null;
  crm_checked_at: Ts | null;
  gate_status: Generated<string>;
  gate_reason: string | null;
  gate_segment: string | null;
  gate_evidence: Json | null;
  gate_checked_at: Ts | null;
  updated_at: Generated<Date>;
}

export interface ProspectCandidatesTable {
  domain: string;
  source: string;
  source_ref: Json;
  first_seen: Generated<Date>;
  account_id: string | null;
  gate_status: Generated<string>;
  gate_reason: string | null;
  gate_segment: string | null;
  gate_evidence: Json | null;
  gate_checked_at: Ts | null;
}

export interface AdImpressionsTable {
  network: string; // linkedin
  domain: string;
  day_from: ColumnType<string, string, string>; // YYYY-MM-DD
  day_to: ColumnType<string, string, string>;
  company_name: string | null;
  impressions: number;
  account_id: string | null;
  storage_key: string | null;
  ingested_at: Generated<Date>;
}

export interface AdImpressionFilesTable {
  storage_key: string;
  network: string;
  day_from: ColumnType<string, string, string>;
  day_to: ColumnType<string, string, string>;
  rows: number;
  domains_seen: number;
  impressions: number;
  ingested_at: Generated<Date>;
}

// Ad audiences pushed to Primer daily, optional (migration 0013, ad-audience-sync.ts).
export interface AdAudienceSyncsTable {
  slug: string;
  primer_audience_name: string;
  primer_audience_id: string | null;
  primer_dataset: string;
  primer_exit_dataset: string;
  enabled: Generated<boolean>;
  approved_by: string;
  approval: string;
  primer_status: JSONColumnType<PrimerStatusSnapshot> | null;
  primer_status_at: Date | null;
  primer_status_error: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PrimerStatusSnapshot {
  audience: {
    id: string; name: string; status: string | null; sub_status: string | null; is_live: boolean; has_error: boolean;
    errors: unknown; destinations: string[]; synced_destinations: unknown; companies: number | null; people: number | null;
    last_ad_platform_sync: string | null; last_updated_at: string | null;
  } | null;
  datasets: { name: string; id: string; status: string | null; records: number | null; valid: number | null; active_audiences: number | null; synced_at: string | null; stats: unknown }[];
}

export interface AdAudienceMembersTable {
  sync_slug: string;
  domain: string;
  account_id: string | null;
  first_added_at: Generated<Date>;
  last_in_list_at: Generated<Date>;
  exited_at: Date | null;
  exit_reason: string | null;
}

export interface AdAudienceRunsTable {
  id: Generated<string>;
  sync_slug: string;
  started_at: Generated<Date>;
  finished_at: Date | null;
  status: string;
  list_size: number | null;
  joined: number | null;
  exited: number | null;
  returned: number | null;
  accepted: number | null;
  error: string | null;
  detail: JSONColumnType<Record<string, unknown>> | null;
}

export interface Database {
  ad_audience_syncs: AdAudienceSyncsTable;
  ad_audience_members: AdAudienceMembersTable;
  ad_audience_runs: AdAudienceRunsTable;
  imports: ImportsTable;
  accounts: AccountsTable;
  source_rows: SourceRowsTable;
  observations: ObservationsTable;
  field_definitions: FieldDefinitionsTable;
  segments: SegmentsTable;
  segment_versions: SegmentVersionsTable;
  exports: ExportsTable;
  refresh_requests: RefreshRequestsTable;
  spend_approvals: SpendApprovalsTable;
  enrichment_jobs: EnrichmentJobsTable;
  provider_runs: ProviderRunsTable;
  enrichment_job_items: EnrichmentJobItemsTable;
  spend_limits: SpendLimitsTable;
  app_settings: AppSettingsTable;
  crm_owners: CrmOwnersTable;
  contacts: ContactsTable;
  api_keys: ApiKeysTable;
  spend_reservations: SpendReservationsTable;
  factors_report_days: FactorsReportDaysTable;
  factors_report_rows: FactorsReportRowsTable;
  web_events: WebEventsTable;
  factors_domains: FactorsDomainsTable;
  prospect_candidates: ProspectCandidatesTable;
  call_extractions: CallExtractionsTable;
  champion_moves: ChampionMovesTable;
  ad_impressions: AdImpressionsTable;
  ad_impression_files: AdImpressionFilesTable;
  store_snapshots: StoreSnapshotsTable;
  contact_departures: ContactDeparturesTable;
  account_flags: AccountFlagsTable;
}
