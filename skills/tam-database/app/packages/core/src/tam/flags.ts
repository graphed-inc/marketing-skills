import { sql, type Kysely } from "kysely";
import type { Database } from "../db/types";

// One-click flags on the account page. Anyone signed in can set or clear one; the
// current flag lives on accounts.rep_flag, every change is kept in account_flags.
//   bad_fit     leaves every list, play, export and ad audience until someone clears it (query.ts flagHide)
//   not_now     leaves /top for NOT_NOW_DAYS, then comes back on its own
//   wrong_data  stays visible; it's listed on /admin so the record (or the rule that made it) gets fixed
// Bad-fit flags on accounts that sources added automatically are grouped on /admin by source and category, which is
// how the ICP gate's rules get tuned (fiber ISPs typed as SaaS, a sorority, …).

export const REP_FLAGS = ["bad_fit", "wrong_data", "not_now"] as const;
export type RepFlag = (typeof REP_FLAGS)[number];
export const NOT_NOW_DAYS = 30;
export const REP_FLAG_LABEL: Record<RepFlag, string> = { bad_fit: "Bad fit", wrong_data: "Wrong data", not_now: "Not now" };

type DB = Kysely<Database>;

export async function setRepFlag(db: DB, accountId: string, flag: RepFlag, by: string, note: string | null): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.updateTable("account_flags").set({ cleared_at: new Date(), cleared_by: by }).where("account_id", "=", accountId).where("cleared_at", "is", null).execute();
    await trx.insertInto("account_flags").values({ account_id: accountId, flag, note, by }).execute();
    await trx.updateTable("accounts").set({ rep_flag: flag, rep_flag_at: new Date(), rep_flag_by: by, rep_flag_note: note }).where("id", "=", accountId).execute();
  });
}

export async function clearRepFlag(db: DB, accountId: string, by: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.updateTable("account_flags").set({ cleared_at: new Date(), cleared_by: by }).where("account_id", "=", accountId).where("cleared_at", "is", null).execute();
    await trx.updateTable("accounts").set({ rep_flag: null, rep_flag_at: null, rep_flag_by: null, rep_flag_note: null }).where("id", "=", accountId).execute();
  });
}

/** For /admin: open flags, newest first, plus bad-fit counts by how the account got into the TAM and its category. */
export async function flagReview(db: DB) {
  const open = await db
    .selectFrom("accounts")
    .select(["id", "domain", "name", "tam_segment", "ecom_subsegment", "industry", "tam_source", "rep_flag", "rep_flag_at", "rep_flag_by", "rep_flag_note"])
    .where("rep_flag", "is not", null)
    .orderBy("rep_flag_at", "desc")
    .limit(200)
    .execute();
  const badFitBySource = await sql<{ source: string; segment: string | null; category: string | null; n: number }>`
    select coalesce(tam_source, 'TAM sheet') as source, tam_segment as segment, coalesce(nullif(ecom_subsegment, ''), split_part(industry, ' / ', 1)) as category, count(*)::int as n
    from accounts where rep_flag = 'bad_fit' group by 1, 2, 3 order by 4 desc limit 30`.execute(db);
  return { open, badFitBySource: badFitBySource.rows };
}
