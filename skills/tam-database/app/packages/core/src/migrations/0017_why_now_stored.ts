import { Kysely, sql } from "kysely";

// Stored why-now score (2026-11-16, tam/priority.ts). Before this, the why_now sort recalculated every weight for
// every active account on each request (~4.4 s over 186K rows). The daily jobs now write the result to the account:
//   why_now_score   sum of every why-now weight the account earns (the existing why_now sort)
//   why_now_intent  the same sum without the background-only weights (query.ts WHY_NOW_INFO_KEYS: competitor seen
//                   in a scan, store age, new store, headcount growth, sells internationally): reasons to act THIS week, used by /top
//   why_now_keys    which weights it earns (WHY_NOW_WEIGHTS keys), for reason filters and counts
//   why_now_at      when it last changed (the run time is in app_settings why_now_last_run)
// Tags on screen are still computed live from the row (why-now.ts), so a tag can appear a few hours before the rank moves.
//
// Page speed (same day): the default Accounts list sorted 186K rows on a regex over revenue_range every request (~1 s),
// then counted them with a second full scan. revenue_sort = the USD estimate, else the band's lower bound (SaaS rows
// with a band only), so one indexed column orders both. Band-only accounts now sit next to USD accounts of the same
// size instead of after every account with a USD figure. The crm_lifecycle partial index lets the default count run
// as an index-only scan.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table accounts add column revenue_sort numeric generated always as (coalesce(revenue_annual_usd,
    case when revenue_range ~* '^\\$?[0-9.]+\\s*[kmb]' then substring(revenue_range from '^\\$?([0-9.]+)')::numeric
      * case lower(substring(revenue_range from '^\\$?[0-9.]+\\s*([kmbKMB])')) when 'k' then 1e3 when 'm' then 1e6 else 1e9 end
    end)) stored`.execute(db);
  await sql`create index accounts_revenue_sort_idx on accounts (revenue_sort desc nulls last, id) where tam_status = 'active'`.execute(db);
  await sql`create index accounts_active_crm_idx on accounts (crm_lifecycle) where tam_status = 'active'`.execute(db);
  await sql`alter table accounts
    add column why_now_score smallint,
    add column why_now_intent smallint,
    add column why_now_keys text[],
    add column why_now_at timestamptz`.execute(db);
  await sql`create index accounts_why_now_idx on accounts (why_now_score desc nulls last, revenue_sort desc nulls last, id) where tam_status = 'active'`.execute(db);
  await sql`create index accounts_why_now_intent_idx on accounts (why_now_intent desc, why_now_score desc) where tam_status = 'active' and why_now_intent > 0`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists accounts_active_crm_idx`.execute(db);
  await sql`drop index if exists accounts_revenue_sort_idx`.execute(db);
  await sql`alter table accounts drop column if exists revenue_sort`.execute(db);
  await sql`drop index if exists accounts_why_now_intent_idx`.execute(db);
  await sql`drop index if exists accounts_why_now_idx`.execute(db);
  await sql`alter table accounts drop column if exists why_now_score, drop column if exists why_now_intent,
    drop column if exists why_now_keys, drop column if exists why_now_at`.execute(db);
}
