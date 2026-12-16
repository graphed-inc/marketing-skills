import { Kysely, sql } from "kysely";

// Subdomain roll-up (2026-11-12, tam/subdomains.ts). A subdomain account (ca.brand.com) that is really the
// brand's own site is marked alias_of = brand account id and tam_status = 'alias'. Nothing is deleted or merged;
// the child's domain is also appended to the parent's accounts.aliases so visits, calls and impressions roll up.
// tam_status has no CHECK constraint, so 'alias' needs no schema change; every default view filters
// tam_status = 'active', which hides aliases. `subdomains --undo` reverses it all.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table accounts add column alias_of bigint references accounts(id)`.execute(db);
  await sql`create index accounts_alias_of_idx on accounts (alias_of) where alias_of is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists accounts_alias_of_idx`.execute(db);
  await sql`alter table accounts drop column if exists alias_of`.execute(db);
}
