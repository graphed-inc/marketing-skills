// Times the common team queries against whatever database DATABASE_URL points at.
// npm run -w @app/jobs bench (read-only; uses the team pool).
import { sql } from "kysely";
import { destroyDb, getTeamDb } from "@app/core";
import { missingSummary, parseFilters, searchAccounts } from "@app/core/tam/query";
const db = getTeamDb();
const cases: [string, string][] = [
  ["Shopify $2–20M, store <5y, on a competitor", "segment=ecommerce&platform=Shopify&revenue_min=2000000&revenue_max=20000000&store_age_max_years=5&competitor=rivalco,otherco"],
  ["Shopify $2–20M, store <5y (without tech)", "segment=ecommerce&platform=Shopify&revenue_min=2000000&revenue_max=20000000&store_age_max_years=5"],
  ["Pet + site visit reported (12 mo)", "subsegment=Pet&website_visit=reported"],
  ["Pet + site visit DATED (12 mo)", "subsegment=Pet&website_visit=dated"],
  ["New leader DATED (3 mo)", "new_leader=dated"],
  ["New leader reported", "new_leader=reported"],
  ["All accounts, page 2000", "sort=revenue_desc"],
  ["Industry prefix + state", "industry=Pets %26 Animals&state=CA,NY"],
  ["Search domain prefix", "q=fixture-1234"],
];
for (const [label, qs] of cases) {
  const p = parseFilters(new URLSearchParams(qs));
  if (!p.ok) { console.log(label, p.error); continue; }
  const page = label.includes("page 2000") ? 2000 : 1;
  const t0 = Date.now();
  const r = await searchAccounts(db, p.filters, page, 50);
  const t1 = Date.now();
  const g = await missingSummary(db, p.filters);
  const t2 = Date.now();
  console.log(`${label.padEnd(46)} total=${String(r.total).padStart(6)}  list+count ${String(t1 - t0).padStart(4)} ms  gaps ${String(t2 - t1).padStart(4)} ms  (revenue missing ${g.revenue}, tech unchecked ${g.competitor_tech_unchecked})`);
}
const size = await sql<{ t: string; s: string }>`select relname t, pg_size_pretty(pg_total_relation_size(relid)) s from pg_catalog.pg_statio_user_tables order by pg_total_relation_size(relid) desc limit 6`.execute(db);
const total = await sql<{ s: string }>`select pg_size_pretty(pg_database_size(current_database())) s`.execute(db);
console.log("db size", total.rows[0].s, size.rows);
await destroyDb();
