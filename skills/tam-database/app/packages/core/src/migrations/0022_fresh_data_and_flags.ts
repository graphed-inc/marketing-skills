import { Kysely, sql } from "kysely";

// Fresher data and rep feedback:
//   store_snapshots + store_growth/store_state   all ecom stores rechecked in Store Leads (weekly best-fit, monthly rest)
//   contacts.checked_at + contact_departures     monthly check: people who left are removed (and logged), fresh ones added
//   founders_checked_at                          founder / owner contacts for $2–10M ecom (GetLeads)
//   signup_* / app_*                             free sign-up form submissions + what the product found for them (HubSpot contact fields, clients/hubspot.json)
//   rep_flag* + account_flags                    one-click "Bad fit / Wrong data / Not now" on the account page
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("accounts")
    .addColumn("store_growth", sql`text[]`)
    .addColumn("store_growth_at", "timestamptz")
    .addColumn("store_state", "text")
    .addColumn("founders_checked_at", "timestamptz")
    .addColumn("contacts_checked_at", "timestamptz")
    .addColumn("signup_at", "timestamptz")
    .addColumn("signup_name", "text")
    .addColumn("signup_email", "text")
    .addColumn("signup_title", "text")
    .addColumn("app_score", "smallint")
    .addColumn("app_flag", "boolean")
    .addColumn("app_integration", "text")
    .addColumn("rep_flag", "text")
    .addColumn("rep_flag_at", "timestamptz")
    .addColumn("rep_flag_by", "text")
    .addColumn("rep_flag_note", "text")
    .execute();
  await sql`create index accounts_rep_flag_idx on accounts (rep_flag) where rep_flag is not null`.execute(db);
  await sql`create index accounts_signup_at_idx on accounts (signup_at) where signup_at is not null`.execute(db);
  await sql`create index accounts_store_checked_idx on accounts (store_checked_at nulls first) where tam_segment = 'ecommerce' and tam_status = 'active'`.execute(db);

  await db.schema.alterTable("contacts").addColumn("checked_at", "timestamptz").execute();

  // One row per (account, day): Store Leads visits + sales, so growth is measured against our own history
  // (Store Leads history snapshots aren't on our plan).
  await db.schema
    .createTable("store_snapshots")
    .addColumn("account_id", "bigint", (c) => c.notNull().references("accounts.id").onDelete("cascade"))
    .addColumn("day", "date", (c) => c.notNull())
    .addColumn("visits", "integer")
    .addColumn("sales_usd", "bigint")
    .addColumn("platform", "text")
    .addColumn("plan", "text")
    .addPrimaryKeyConstraint("store_snapshots_pk", ["account_id", "day"])
    .execute();

  // People who left an account. Kept so they aren't re-added from a stale index, and as history.
  await db.schema
    .createTable("contact_departures")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("account_id", "bigint", (c) => c.notNull().references("accounts.id").onDelete("cascade"))
    .addColumn("full_name", "text")
    .addColumn("title", "text")
    .addColumn("work_email", "text")
    .addColumn("linkedin_url", "text", (c) => c.notNull())
    .addColumn("new_employer", "text")
    .addColumn("new_domain", "text")
    .addColumn("new_title", "text")
    .addColumn("detected_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create unique index contact_departures_uq on contact_departures (account_id, linkedin_url)`.execute(db);

  // Every flag a teammate sets or clears (accounts.rep_flag holds the current one).
  await db.schema
    .createTable("account_flags")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("account_id", "bigint", (c) => c.notNull().references("accounts.id").onDelete("cascade"))
    .addColumn("flag", "text", (c) => c.notNull())
    .addColumn("note", "text")
    .addColumn("by", "text", (c) => c.notNull())
    .addColumn("created_at", "timestamptz", (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn("cleared_at", "timestamptz")
    .addColumn("cleared_by", "text")
    .execute();
  await sql`create index account_flags_account_idx on account_flags (account_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("account_flags").execute();
  await db.schema.dropTable("contact_departures").execute();
  await db.schema.dropTable("store_snapshots").execute();
  await db.schema.alterTable("contacts").dropColumn("checked_at").execute();
  await db.schema
    .alterTable("accounts")
    .dropColumn("store_growth").dropColumn("store_growth_at").dropColumn("store_state").dropColumn("founders_checked_at").dropColumn("contacts_checked_at")
    .dropColumn("signup_at").dropColumn("signup_name").dropColumn("signup_email").dropColumn("signup_title")
    .dropColumn("app_score").dropColumn("app_flag").dropColumn("app_integration")
    .dropColumn("rep_flag").dropColumn("rep_flag_at").dropColumn("rep_flag_by").dropColumn("rep_flag_note")
    .execute();
}
