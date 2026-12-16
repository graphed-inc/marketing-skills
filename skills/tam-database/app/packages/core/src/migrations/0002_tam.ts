import { Kysely, sql } from "kysely";

// The shared account database.
//
//   accounts            one row per normalized domain; typed columns hold the CURRENT best value
//                       (a cache recomputed from observations by refreshCurrent())
//   observations        every value ever seen, with source, dates, precedence and evidence (history)
//   imports/source_rows every file ever imported and every row in it (raw values, result, review queue)
//   field_definitions   the data dictionary (synced from tam/fields.ts)
//   segments/…          saved, versioned filter definitions + export snapshots of stable account ids
//   enrichment_*        admin-only paid enrichment: jobs, provider runs (dedupe + resume), ledger
//   refresh_requests    team asks an admin to refresh stale/missing data
//   api_keys            hashed bearer keys for the read API
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("example_heartbeats").ifExists().execute();

  // ---- imports -----------------------------------------------------------
  await db.schema
    .createTable("imports")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("source_name", "text", (c) => c.notNull()) // e.g. tam_sheet
    .addColumn("source_kind", "text", (c) => c.notNull()) // curated_import | bulk_export | manual
    .addColumn("profile", "text", (c) => c.notNull()) //     header mapping profile
    .addColumn("mapping_version", "integer", (c) => c.notNull())
    .addColumn("file_name", "text", (c) => c.notNull())
    .addColumn("file_bytes", "bigint", (c) => c.notNull())
    .addColumn("checksum_sha256", "text", (c) => c.notNull())
    .addColumn("storage_key", "text")
    .addColumn("as_of", "date", (c) => c.notNull()) //       the date the source data describes
    .addColumn("status", "text", (c) => c.notNull().defaultTo("running"))
    .addColumn("total_rows", "integer")
    .addColumn("processed_rows", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("counts", "jsonb", (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn("header_map", "jsonb", (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn("unmapped_columns", "jsonb", (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn("error", "text")
    .addColumn("started_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("finished_at", "timestamptz")
    .execute();
  await sql`create index imports_checksum_idx on imports (checksum_sha256)`.execute(db);

  // ---- accounts ----------------------------------------------------------
  await db.schema
    .createTable("accounts")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("domain", "text", (c) => c.notNull().unique())
    .addColumn("aliases", sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn("hosted_store", "boolean", (c) => c.notNull().defaultTo(false))
    // current best values (see tam/fields.ts)
    .addColumn("name", "text")
    .addColumn("linkedin_url", "text")
    .addColumn("employee_range", "text")
    .addColumn("hq_city", "text")
    .addColumn("hq_state", "text")
    .addColumn("hq_country", "text")
    .addColumn("founded_year_est", "integer")
    .addColumn("tam_segment", "text")
    .addColumn("industry", "text")
    .addColumn("ecom_subsegment", "text")
    .addColumn("target_subsegment", "text")
    .addColumn("tam_source", "text")
    .addColumn("platform", "text")
    .addColumn("store_created_date", "date")
    .addColumn("product_count", "integer")
    .addColumn("revenue_range", "text")
    .addColumn("revenue_annual_usd", "numeric")
    .addColumn("sig_new_leader", "boolean")
    .addColumn("sig_website_visit", "boolean")
    .addColumn("sig_store_lt_3y", "boolean")
    .addColumn("hit_any_signal", "boolean")
    .addColumn("signals_hit", "jsonb")
    .addColumn("signal_type", "text")
    .addColumn("has_currency_selector", "boolean")
    .addColumn("currencies", "jsonb")
    .addColumn("website_checked", "text")
    .addColumn("has_pricing_page", "boolean")
    .addColumn("has_signup_cta", "boolean")
    .addColumn("has_demo_cta", "boolean")
    .addColumn("has_app_store_links", "boolean")
    .addColumn("crm_company_id", "text")
    .addColumn("crm_status", "text")
    // derived evidence rollups
    .addColumn("competitor_tech", "jsonb", (c) => c.notNull().defaultTo(sql`'{}'::jsonb`)) // {rivalco:"likely",…}
    .addColumn("signal_expires", "jsonb", (c) => c.notNull().defaultTo(sql`'{}'::jsonb`)) //  {sig_x:"2027-01-26T…"}
    .addColumn("provenance", "jsonb", (c) => c.notNull().defaultTo(sql`'{}'::jsonb`)) //      {field:{obs,src,kind,at,event,basis,exp}}
    .addColumn("first_import_id", "bigint", (c) => c.references("imports.id"))
    .addColumn("last_import_id", "bigint", (c) => c.references("imports.id"))
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("updated_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  for (const col of ["tam_segment", "ecom_subsegment", "platform", "hq_state", "hq_country", "revenue_annual_usd", "store_created_date", "updated_at", "crm_company_id", "linkedin_url"]) {
    await sql`create index ${sql.raw(`accounts_${col}_idx`)} on accounts (${sql.ref(col)})`.execute(db);
  }
  await sql`create index accounts_domain_pattern_idx on accounts (domain text_pattern_ops)`.execute(db);
  await sql`create index accounts_industry_pattern_idx on accounts (lower(industry) text_pattern_ops)`.execute(db);
  await sql`create index accounts_seg_rev_idx on accounts (tam_segment, revenue_annual_usd)`.execute(db);
  await sql`create index accounts_sig_leader_idx on accounts (id) where sig_new_leader`.execute(db);
  await sql`create index accounts_sig_visit_idx on accounts (id) where sig_website_visit`.execute(db);
  await sql`create index accounts_competitor_tech_idx on accounts using gin (competitor_tech)`.execute(db);

  // ---- source rows (raw values + review queue) ---------------------------
  await db.schema
    .createTable("source_rows")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("import_id", "bigint", (c) => c.notNull().references("imports.id"))
    .addColumn("row_number", "integer", (c) => c.notNull()) // 1-based data row (header excluded)
    .addColumn("raw", "jsonb", (c) => c.notNull())
    .addColumn("domain_raw", "text")
    .addColumn("domain_norm", "text")
    .addColumn("account_id", "bigint", (c) => c.references("accounts.id"))
    .addColumn("result", "text", (c) => c.notNull()) // inserted|updated|unchanged|duplicate_in_file|review|rejected
    .addColumn("reason", "text")
    .addColumn("warnings", "jsonb")
    .addColumn("review_status", "text") //              open|resolved|dismissed (result=review only)
    .addColumn("review_note", "text")
    .addUniqueConstraint("source_rows_import_row_uq", ["import_id", "row_number"])
    .execute();
  await sql`create index source_rows_account_idx on source_rows (account_id)`.execute(db);
  await sql`create index source_rows_review_idx on source_rows (import_id) where result = 'review'`.execute(db);

  // ---- enrichment (before observations, which reference provider runs) ---
  await db.schema
    .createTable("spend_approvals")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("stage", "text", (c) => c.notNull()) // trial_1 | trial_10 | batch | recurring
    .addColumn("scope", "jsonb", (c) => c.notNull()) // accounts, fields, adapters, cohort/frequency for recurring
    .addColumn("est_usd", "numeric", (c) => c.notNull())
    .addColumn("cap_usd", "numeric", (c) => c.notNull())
    .addColumn("approved_by", "text", (c) => c.notNull())
    .addColumn("approval_text", "text", (c) => c.notNull()) // the approver's words, verbatim
    .addColumn("approved_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  await db.schema
    .createTable("enrichment_jobs")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("status", "text", (c) => c.notNull().defaultTo("planned")) // planned|approved|running|paused|done|failed|cancelled
    .addColumn("stage", "text", (c) => c.notNull().defaultTo("batch"))
    .addColumn("account_ids", sql`bigint[]`, (c) => c.notNull())
    .addColumn("groups", sql`text[]`, (c) => c.notNull()) // requested field groups
    .addColumn("plan", "jsonb", (c) => c.notNull())
    .addColumn("est_usd", "numeric", (c) => c.notNull())
    .addColumn("max_usd", "numeric", (c) => c.notNull()) // worst-case liability of the plan
    .addColumn("cap_usd", "numeric") //                      hard cap, set only by an approval
    .addColumn("approval_id", "bigint", (c) => c.references("spend_approvals.id"))
    .addColumn("refresh_request_id", "bigint")
    .addColumn("created_by", "text", (c) => c.notNull())
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("started_at", "timestamptz")
    .addColumn("finished_at", "timestamptz")
    .addColumn("report", "jsonb")
    .execute();

  await db.schema
    .createTable("provider_runs")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("work_key", "text", (c) => c.notNull().unique()) // account+adapter+input version+refresh window
    .addColumn("account_id", "bigint", (c) => c.notNull().references("accounts.id"))
    .addColumn("adapter", "text", (c) => c.notNull())
    .addColumn("tool_id", "text", (c) => c.notNull())
    .addColumn("input", "jsonb", (c) => c.notNull())
    .addColumn("input_version", "integer", (c) => c.notNull())
    .addColumn("idempotency_key", "text", (c) => c.notNull())
    .addColumn("run_id", "text") //                       Graphed trn_… id, persisted before waiting
    .addColumn("status", "text", (c) => c.notNull()) //   reserved|started|ready|parsed|failed|unknown
    .addColumn("first_job_id", "bigint", (c) => c.references("enrichment_jobs.id"))
    .addColumn("est_usd", "numeric", (c) => c.notNull())
    .addColumn("max_usd", "numeric", (c) => c.notNull())
    .addColumn("billed_usd", "numeric")
    .addColumn("billing_settled", "boolean", (c) => c.notNull().defaultTo(false))
    .addColumn("result", "jsonb")
    .addColumn("parse_summary", "jsonb")
    .addColumn("error", "text")
    .addColumn("attempts", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("started_at", "timestamptz")
    .addColumn("finished_at", "timestamptz")
    .execute();
  await sql`create index provider_runs_account_idx on provider_runs (account_id, adapter)`.execute(db);
  await sql`create index provider_runs_open_idx on provider_runs (status) where status in ('reserved','started') or not billing_settled`.execute(db);

  await db.schema
    .createTable("enrichment_job_items")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("job_id", "bigint", (c) => c.notNull().references("enrichment_jobs.id"))
    .addColumn("account_id", "bigint", (c) => c.notNull().references("accounts.id"))
    .addColumn("adapter", "text")
    .addColumn("groups", sql`text[]`, (c) => c.notNull())
    .addColumn("decision", "text", (c) => c.notNull()) // fetch|covered|cached|no_adapter|no_identity|skipped_budget
    .addColumn("provider_run_id", "bigint", (c) => c.references("provider_runs.id"))
    .addColumn("outcome", "text") //                     fresh|cached|shared|resumed|failed|pending
    .addColumn("est_usd", "numeric", (c) => c.notNull().defaultTo(0))
    .addColumn("max_usd", "numeric", (c) => c.notNull().defaultTo(0))
    .execute();
  await sql`create index enrichment_job_items_job_idx on enrichment_job_items (job_id)`.execute(db);

  await db.schema
    .createTable("spend_limits")
    .addColumn("scope", "text", (c) => c.primaryKey()) // daily | monthly
    .addColumn("cap_usd", "numeric", (c) => c.notNull())
    .addColumn("set_by", "text", (c) => c.notNull())
    .addColumn("set_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  // Paid enrichment starts disabled: zero daily/monthly budget until an admin approves one.
  await sql`insert into spend_limits (scope, cap_usd, set_by) values ('daily', 0, 'migration'), ('monthly', 0, 'migration')`.execute(db);

  await db.schema
    .createTable("app_settings")
    .addColumn("key", "text", (c) => c.primaryKey())
    .addColumn("value", "jsonb", (c) => c.notNull())
    .addColumn("updated_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`insert into app_settings (key, value) values ('paid_enrichment_enabled', 'false'::jsonb), ('recurring_refresh_enabled', 'false'::jsonb)`.execute(db);

  // ---- observations ------------------------------------------------------
  await db.schema
    .createTable("observations")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("account_id", "bigint", (c) => c.notNull().references("accounts.id"))
    .addColumn("field_key", "text", (c) => c.notNull())
    .addColumn("value", "jsonb", (c) => c.notNull())
    .addColumn("source_kind", "text", (c) => c.notNull()) // manual|curated_import|provider|bulk_export|ai_proposed
    .addColumn("source_name", "text", (c) => c.notNull()) // tam_sheet, apify:…, manual
    .addColumn("precedence", "smallint", (c) => c.notNull())
    .addColumn("observed_at", "timestamptz", (c) => c.notNull()) // when the source saw/reported it
    .addColumn("event_date", "date") //                             when it happened, only if known
    .addColumn("date_basis", "text", (c) => c.notNull()) //         event|observed|source_reported
    .addColumn("expires_at", "timestamptz") //                      rolling-window signals
    .addColumn("source_row_id", "bigint", (c) => c.references("source_rows.id"))
    .addColumn("provider_run_id", "bigint", (c) => c.references("provider_runs.id"))
    .addColumn("source_url", "text")
    .addColumn("confidence", "text") //                             confirmed|likely|estimate|reported
    .addColumn("method", "text")
    .addColumn("evidence", "jsonb")
    .addColumn("status", "text", (c) => c.notNull().defaultTo("active")) // active|rejected
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create index observations_account_field_idx on observations (account_id, field_key, precedence desc, observed_at desc, id desc)`.execute(db);
  await sql`create index observations_event_idx on observations (field_key, event_date) where event_date is not null`.execute(db);

  // ---- data dictionary ---------------------------------------------------
  await db.schema
    .createTable("field_definitions")
    .addColumn("key", "text", (c) => c.primaryKey())
    .addColumn("label", "text", (c) => c.notNull())
    .addColumn("type", "text", (c) => c.notNull())
    .addColumn("column_name", "text")
    .addColumn("field_group", "text", (c) => c.notNull())
    .addColumn("meaning", "text", (c) => c.notNull())
    .addColumn("units", "text")
    .addColumn("allowed_values", "jsonb")
    .addColumn("kind", "text", (c) => c.notNull())
    .addColumn("freshness_days", "integer")
    .addColumn("window_days", "integer")
    .addColumn("date_basis", "text", (c) => c.notNull())
    .addColumn("source_precedence", "text", (c) => c.notNull())
    .addColumn("version", "integer", (c) => c.notNull())
    .addColumn("updated_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  // ---- segments + exports ------------------------------------------------
  await db.schema
    .createTable("segments")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("slug", "text", (c) => c.notNull().unique())
    .addColumn("name", "text", (c) => c.notNull())
    .addColumn("description", "text")
    .addColumn("filters", "jsonb", (c) => c.notNull())
    .addColumn("version", "integer", (c) => c.notNull().defaultTo(1))
    .addColumn("created_by", "text", (c) => c.notNull())
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("updated_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createTable("segment_versions")
    .addColumn("segment_id", "bigint", (c) => c.notNull().references("segments.id"))
    .addColumn("version", "integer", (c) => c.notNull())
    .addColumn("filters", "jsonb", (c) => c.notNull())
    .addColumn("created_by", "text", (c) => c.notNull())
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint("segment_versions_pk", ["segment_id", "version"])
    .execute();
  await db.schema
    .createTable("exports")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("segment_id", "bigint", (c) => c.references("segments.id"))
    .addColumn("segment_version", "integer")
    .addColumn("filters", "jsonb", (c) => c.notNull())
    .addColumn("account_ids", sql`bigint[]`, (c) => c.notNull())
    .addColumn("row_count", "integer", (c) => c.notNull())
    .addColumn("truncated", "boolean", (c) => c.notNull().defaultTo(false))
    .addColumn("requested_by", "text", (c) => c.notNull())
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  // ---- team → admin refresh requests -------------------------------------
  await db.schema
    .createTable("refresh_requests")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("account_ids", sql`bigint[]`, (c) => c.notNull())
    .addColumn("fields", sql`text[]`, (c) => c.notNull())
    .addColumn("requested_by", "text", (c) => c.notNull())
    .addColumn("note", "text")
    .addColumn("status", "text", (c) => c.notNull().defaultTo("open")) // open|planned|done|declined
    .addColumn("job_id", "bigint", (c) => c.references("enrichment_jobs.id"))
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  // ---- contacts (only for selected accounts; empty at launch) ------------
  await db.schema
    .createTable("contacts")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("account_id", "bigint", (c) => c.notNull().references("accounts.id"))
    .addColumn("full_name", "text")
    .addColumn("title", "text")
    .addColumn("role_bucket", "text") // role buckets (money-titles.ts), e.g. buyer|founder|other
    .addColumn("work_email", "text")
    .addColumn("linkedin_url", "text")
    .addColumn("source", "text", (c) => c.notNull())
    .addColumn("provider_run_id", "bigint", (c) => c.references("provider_runs.id"))
    .addColumn("email_status", "text") // valid|invalid|catch_all|unknown — catch-all is not verified
    .addColumn("email_verified_at", "timestamptz")
    .addColumn("employment_start", "date")
    .addColumn("employment_start_basis", "text")
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("updated_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create unique index contacts_account_linkedin_uq on contacts (account_id, linkedin_url) where linkedin_url is not null`.execute(db);

  // ---- API keys ----------------------------------------------------------
  await db.schema
    .createTable("api_keys")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("name", "text", (c) => c.notNull())
    .addColumn("role", "text", (c) => c.notNull()) // reader (the only role the public API accepts)
    .addColumn("key_prefix", "text", (c) => c.notNull())
    .addColumn("key_hash", "text", (c) => c.notNull().unique())
    .addColumn("created_by", "text", (c) => c.notNull())
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("revoked_at", "timestamptz")
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const t of [
    "api_keys", "contacts", "refresh_requests", "exports", "segment_versions", "segments",
    "field_definitions", "observations", "app_settings", "spend_limits", "enrichment_job_items",
    "provider_runs", "enrichment_jobs", "spend_approvals", "source_rows", "accounts", "imports",
  ]) {
    await db.schema.dropTable(t).ifExists().execute();
  }
}
