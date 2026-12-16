import { Kysely } from "kysely";

// Model-written opening lines (core/tam/openers.ts), for the top /top accounts first; every other account
// keeps the rule-based line from brief.ts. opener_tier = engaged (repeat visits + known business → offer advice) | signal
// (little known → lead with the strongest signal); opener_fact = the fact the line was built on, for review.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("accounts")
    .addColumn("opener_text", "text")
    .addColumn("opener_tier", "text")
    .addColumn("opener_fact", "text")
    .addColumn("opener_model", "text")
    .addColumn("opener_at", "timestamptz")
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("accounts").dropColumn("opener_text").dropColumn("opener_tier").dropColumn("opener_fact").dropColumn("opener_model").dropColumn("opener_at").execute();
}
