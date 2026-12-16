import { Kysely, sql } from "kysely";

// Factors.ai website/app intent (optional integration).
//
//   factors_report_days   one row per ET day of the "TAM Feed – Sessions" saved report ingested
//   factors_report_rows   that report's rows (domain × landing URL × channel): discovery for every
//                         visiting domain, TAM or not. Re-ingesting a day replaces its rows.
//   web_events            per-event history from the Factors journey API (sessions, page views,
//                         form submits) for TAM accounts and gate candidates. Visitor ids are
//                         hashed; emails and names are never stored.
//   factors_domains       one row per visiting domain: activity rollups (web vs app), CRM touch
//                         state, and the ICP gate decision for domains not in the TAM.
//   accounts.tam_status   active | candidate | rejected. Factors-discovered accounts start as
//                         candidates and stay out of every team view until approved.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("accounts").addColumn("tam_status", "text", (c) => c.notNull().defaultTo("active")).execute();
  await sql`create index accounts_tam_status_idx on accounts (tam_status) where tam_status <> 'active'`.execute(db);

  await db.schema
    .createTable("factors_report_days")
    .addColumn("day", "date", (c) => c.primaryKey())
    .addColumn("rows", "integer", (c) => c.notNull())
    .addColumn("sessions", "integer", (c) => c.notNull())
    .addColumn("domains", "integer", (c) => c.notNull())
    .addColumn("storage_key", "text")
    .addColumn("ingested_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  await db.schema
    .createTable("factors_report_rows")
    .addColumn("day", "date", (c) => c.notNull())
    .addColumn("domain", "text", (c) => c.notNull())
    .addColumn("surface", "text", (c) => c.notNull()) //  web | app | internal | other
    .addColumn("landing_url", "text", (c) => c.notNull())
    .addColumn("page_class", "text", (c) => c.notNull())
    .addColumn("channel", "text")
    .addColumn("sessions", "integer", (c) => c.notNull())
    .addColumn("seconds", "numeric", (c) => c.notNull())
    .execute();
  await sql`create index factors_report_rows_domain_idx on factors_report_rows (domain, day)`.execute(db);
  await sql`create index factors_report_rows_day_idx on factors_report_rows (day)`.execute(db);

  await db.schema
    .createTable("web_events")
    .addColumn("event_id", "text", (c) => c.primaryKey())
    .addColumn("domain", "text", (c) => c.notNull())
    .addColumn("ts", "timestamptz", (c) => c.notNull())
    .addColumn("kind", "text", (c) => c.notNull()) //     session | pageview | form
    .addColumn("surface", "text", (c) => c.notNull()) //  web | app | internal | other
    .addColumn("path", "text") //                         host + path, no query string
    .addColumn("page_class", "text", (c) => c.notNull())
    .addColumn("channel", "text")
    .addColumn("seconds", "numeric")
    .addColumn("page_count", "integer")
    .addColumn("visitor", "text") //                      sha256 of the Factors user id (first 16 hex)
    .addColumn("known_visitor", "boolean", (c) => c.notNull().defaultTo(false))
    .execute();
  await sql`create index web_events_domain_ts_idx on web_events (domain, ts desc)`.execute(db);

  await db.schema
    .createTable("factors_domains")
    .addColumn("domain", "text", (c) => c.primaryKey())
    .addColumn("account_id", "bigint", (c) => c.references("accounts.id"))
    // discovery: first/last day in the report (null = queued by backfill, never seen in the feed)
    .addColumn("first_seen", "date")
    .addColumn("last_seen", "date")
    // journey API state
    .addColumn("journey_status", "text") //               ok | none | error
    .addColumn("journey_through", "timestamptz") //       events stored up to here
    .addColumn("journey_checked_at", "timestamptz")
    // rollups (from web_events)
    .addColumn("web_first_visit", "timestamptz")
    .addColumn("web_last_visit", "timestamptz")
    .addColumn("web_sessions_7d", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("web_sessions_30d", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("web_sessions_90d", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("web_active_days_30d", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("web_seconds_30d", "numeric", (c) => c.notNull().defaultTo(0))
    .addColumn("app_first_seen", "timestamptz")
    .addColumn("app_last_seen", "timestamptz")
    .addColumn("app_sessions_30d", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("last_high_intent_at", "timestamptz")
    .addColumn("last_high_intent_class", "text")
    .addColumn("pages_30d", "jsonb", (c) => c.notNull().defaultTo(sql`'{}'::jsonb`)) // {page_class: views}
    .addColumn("top_page_30d", "text")
    .addColumn("first_channel", "text")
    .addColumn("last_channel", "text")
    .addColumn("visitors_90d", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("known_visitors_90d", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("forms_90d", "integer", (c) => c.notNull().defaultTo(0))
    .addColumn("trend", "text") //                        new | surging | steady | cooling | dark
    .addColumn("intent_score", "numeric", (c) => c.notNull().defaultTo(0))
    .addColumn("quality", "text", (c) => c.notNull().defaultTo("ok")) // ok | scraper | internal
    // CRM touch state (HubSpot via the warehouse), for "not worked yet" lists
    .addColumn("crm_lifecycle", "text")
    .addColumn("crm_last_contacted", "timestamptz")
    .addColumn("crm_open_deals", "integer")
    .addColumn("crm_checked_at", "timestamptz")
    // ICP gate (domains not in the TAM)
    .addColumn("gate_status", "text", (c) => c.notNull().defaultTo("pending")) // tam | pending | candidate | approved | rejected | noise
    .addColumn("gate_reason", "text")
    .addColumn("gate_segment", "text")
    .addColumn("gate_evidence", "jsonb")
    .addColumn("gate_checked_at", "timestamptz")
    .addColumn("updated_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create index factors_domains_account_idx on factors_domains (account_id) where account_id is not null`.execute(db);
  await sql`create index factors_domains_gate_idx on factors_domains (gate_status)`.execute(db);
  await sql`create index factors_domains_last_visit_idx on factors_domains (web_last_visit desc nulls last)`.execute(db);

  // Defaults: auto-add off (an admin reviews the first batches), polite journey pacing for the
  // documented Growth throttle (50 per 15 min), and a daily journey budget.
  await sql`insert into app_settings (key, value) values
    ('factors_auto_add', 'false'::jsonb),
    ('factors_journey_daily_cap', '600'::jsonb),
    ('factors_journey_pacing_ms', '18000'::jsonb)
    on conflict (key) do nothing`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from app_settings where key in ('factors_auto_add', 'factors_journey_daily_cap', 'factors_journey_pacing_ms')`.execute(db);
  for (const t of ["factors_domains", "web_events", "factors_report_rows", "factors_report_days"]) await db.schema.dropTable(t).ifExists().execute();
  await sql`drop index if exists accounts_tam_status_idx`.execute(db);
  await db.schema.alterTable("accounts").dropColumn("tam_status").execute();
}
