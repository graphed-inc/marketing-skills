import { Kysely, sql } from "kysely";

// Three signal families behind the plays page.
//
// 1. Call intel (call-intel.ts). Fireflies meeting notes logged to HubSpot, plus the `cc:` how-did-you-hear
//    summaries, read by a cheap model for competitive facts: the tool they run, tools they compared us with,
//    a stated renewal, pains and the trigger. One row per text in call_extractions; rolled up onto accounts.
//      call_tool / call_tool_at   competitor they use or chose, and the call date we last heard it
//      call_renewal / _basis      'stated' (they told us) or 'estimated' (anniversary of when they'd have
//                                 started with us, when only the tool is known)
//      call_evaluating            tools they compared us with (last 18 months)
//      call_pains / call_trigger / call_quote / call_last_at
// 2. New-store growth (store-signals.ts): Store Leads plan, plan-change date, tags, visits, biggest social
//    following, a weekly visits snapshot for growth, and the breakout reasons the new-store play ranks on.
// 3. Money-title hires (money-titles.ts): buyer titles who started recently
//    (GetLeads role_start_date), and buyer-side contacts at our customers who moved company (champion_moves).
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("call_extractions")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("source", "text", (c) => c.notNull()) //        note | deal_cc | contact_cc | deal_fields
    .addColumn("source_id", "text", (c) => c.notNull()) //     HubSpot engagement / deal / contact id
    .addColumn("text_hash", "text", (c) => c.notNull()) //     re-extract only when the text changes
    .addColumn("occurred_at", "timestamptz", (c) => c.notNull())
    .addColumn("company_ids", sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn("domains", sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn("account_ids", sql`bigint[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn("result", "jsonb") //                           the model's JSON (null while pending/failed)
    .addColumn("status", "text", (c) => c.notNull().defaultTo("pending")) // pending | done | failed | skipped
    .addColumn("error", "text")
    .addColumn("model", "text")
    .addColumn("usd", "numeric")
    .addColumn("extracted_at", "timestamptz")
    .execute();
  await sql`create unique index call_extractions_src_uq on call_extractions (source, source_id)`.execute(db);
  await sql`create index call_extractions_accounts_idx on call_extractions using gin (account_ids)`.execute(db);

  await db.schema
    .createTable("champion_moves")
    .addColumn("linkedin_url", "text", (c) => c.primaryKey())
    .addColumn("full_name", "text")
    .addColumn("old_title", "text")
    .addColumn("old_company_id", "text")
    .addColumn("old_company_name", "text")
    .addColumn("old_domain", "text")
    .addColumn("new_domain", "text")
    .addColumn("new_company_name", "text")
    .addColumn("new_title", "text")
    .addColumn("new_start", "date")
    .addColumn("work_email", "text")
    .addColumn("account_id", "bigint")
    .addColumn("status", "text", (c) => c.notNull()) //        same | moved | unknown
    .addColumn("checked_at", "timestamptz", (c) => c.notNull())
    .addColumn("detected_at", "timestamptz")
    .execute();

  await db.schema
    .alterTable("accounts")
    // call intel
    .addColumn("call_tool", "text")
    .addColumn("call_tool_at", "date")
    .addColumn("call_renewal", "date")
    .addColumn("call_renewal_basis", "text")
    .addColumn("call_evaluating", sql`text[]`)
    .addColumn("call_pains", sql`text[]`)
    .addColumn("call_trigger", "text")
    .addColumn("call_quote", "text")
    .addColumn("call_last_at", "date")
    // new-store growth
    .addColumn("store_plan", "text")
    .addColumn("store_plan_changed_at", "date")
    .addColumn("store_tags", sql`text[]`)
    .addColumn("store_visits", "integer")
    .addColumn("store_visits_growth", "numeric") //            vs our own snapshot 25–60 days earlier
    .addColumn("social_followers_max", "integer")
    .addColumn("store_breakout", sql`text[]`) //               reasons, e.g. {"$4.2M est. sales","Moved to Shopify Plus"}
    .addColumn("store_checked_at", "timestamptz")
    // money-title hires
    .addColumn("money_hire_name", "text")
    .addColumn("money_hire_title", "text")
    .addColumn("money_hire_start", "date")
    .addColumn("money_titles_checked_at", "timestamptz")
    // a buyer-side contact from one of our customers now works here
    .addColumn("champion_name", "text")
    .addColumn("champion_title", "text")
    .addColumn("champion_from", "text")
    .addColumn("champion_start", "date")
    .execute();
  await sql`create index accounts_call_tool_idx on accounts (call_tool) where call_tool is not null`.execute(db);
  await sql`create index accounts_money_hire_idx on accounts (money_hire_start) where money_hire_start is not null`.execute(db);
  await sql`create index accounts_breakout_idx on accounts (id) where store_breakout is not null`.execute(db);
  await sql`create index accounts_champion_idx on accounts (id) where champion_name is not null`.execute(db);
  await sql`create index accounts_tam_source_created_idx on accounts (tam_source, created_at)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const i of ["accounts_call_tool_idx", "accounts_money_hire_idx", "accounts_breakout_idx", "accounts_champion_idx", "accounts_tam_source_created_idx"]) {
    await sql`drop index if exists ${sql.ref(i)}`.execute(db);
  }
  let t = db.schema.alterTable("accounts") as unknown as { dropColumn: (c: string) => typeof t; execute: () => Promise<void> };
  for (const c of [
    "call_tool", "call_tool_at", "call_renewal", "call_renewal_basis", "call_evaluating", "call_pains", "call_trigger", "call_quote", "call_last_at",
    "store_plan", "store_plan_changed_at", "store_tags", "store_visits", "store_visits_growth", "social_followers_max", "store_breakout", "store_checked_at",
    "money_hire_name", "money_hire_title", "money_hire_start", "money_titles_checked_at", "champion_name", "champion_title", "champion_from", "champion_start",
  ]) t = t.dropColumn(c);
  await t.execute();
  await db.schema.dropTable("champion_moves").ifExists().execute();
  await db.schema.dropTable("call_extractions").ifExists().execute();
}
