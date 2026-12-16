import { Kysely, sql } from "kysely";

// Better account-level insight from sales calls: the real closed-lost reasons, the competitors being used,
// renewal dates, and pain points from Fireflies call notes.
//
// call-intel.ts gains a lost-deal pass: every lost Sales-Pipeline deal is read together with the rep's picklist,
// the rep's own words and the Fireflies calls before the loss, and gets the REAL reason (the picklist often says
// "went dark" / "timing" when the calls show "renewed their current vendor" or "chose a competitor"). Notes are now read whole, and
// pains are tagged with a fixed list so they can be filtered and counted.
//
//   lost_reason          real reason on the latest lost deal (LOST_REASONS in call-intel.ts)
//   lost_reason_detail   one line, e.g. "current vendor renewed first; cost had risen to $5K/yr"
//   lost_reason_rep      the rep's picklist value on that deal, as entered
//   lost_reason_differs  the real reason isn't what the picklist says
//   lost_reason_basis    call | rep_note | picklist (where the real reason came from)
//   lost_reason_to       the tool or option they went with (a competitor slug, manual, in_house, agency, or another vendor's name)
//   lost_reason_at       when the deal was lost
//   lost_revisit         a date they or the rep gave to come back (month precision)
//   lost_revisit_when    the condition, e.g. "when the Stripe Payments integration ships"
//   call_pain_tags       pain categories across their calls (PAIN_TAGS in call-intel.ts)
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("accounts")
    .addColumn("lost_reason", "text")
    .addColumn("lost_reason_detail", "text")
    .addColumn("lost_reason_rep", "text")
    .addColumn("lost_reason_differs", "boolean")
    .addColumn("lost_reason_basis", "text")
    .addColumn("lost_reason_to", "text")
    .addColumn("lost_reason_at", "date")
    .addColumn("lost_revisit", "date")
    .addColumn("lost_revisit_when", "text")
    .addColumn("call_pain_tags", sql`text[]`)
    .execute();
  await sql`create index accounts_lost_reason_idx on accounts (lost_reason) where lost_reason is not null`.execute(db);
  await sql`create index accounts_call_pain_tags_idx on accounts using gin (call_pain_tags) where call_pain_tags is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists accounts_lost_reason_idx`.execute(db);
  await sql`drop index if exists accounts_call_pain_tags_idx`.execute(db);
  let t = db.schema.alterTable("accounts") as unknown as { dropColumn: (c: string) => typeof t; execute: () => Promise<void> };
  for (const c of ["lost_reason", "lost_reason_detail", "lost_reason_rep", "lost_reason_differs", "lost_reason_basis", "lost_reason_to", "lost_reason_at", "lost_revisit", "lost_revisit_when", "call_pain_tags"]) t = t.dropColumn(c);
  await t.execute();
}
