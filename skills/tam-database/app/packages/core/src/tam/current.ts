import { sql, type Kysely, type Transaction } from "kysely";
import type { Database } from "../db/types";
import { COLUMN_FIELDS, type FieldDef } from "./fields";

// Recomputes the accounts' typed "current best value" columns from observations.
// Observations are the source of truth; the columns are a cache for fast filters.
// Best value per (account, field) = highest precedence, then newest observed_at,
// then newest id. Rejected observations are ignored. Blank values are never
// observed, so a blank import cell can't erase anything.

function castExpr(f: FieldDef & { column: string }): string {
  const pick = `max(value #>> '{}') filter (where field_key = '${f.key}')`;
  switch (f.type) {
    case "text":
      return pick;
    case "bool":
      return `(${pick})::boolean`;
    case "date":
      return `(${pick})::date`;
    case "number":
      return f.column === "product_count" || f.column === "founded_year_est" || f.column === "instagram_followers" || f.column === "buyer_team_size"
        ? `round((${pick})::numeric)::integer`
        : `(${pick})::numeric`;
    case "json":
      return `(array_agg(value) filter (where field_key = '${f.key}'))[1]`;
  }
}

// timestamps inside JSON rollups are always UTC ISO strings, whatever the session timezone
const UTC = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

const pivotSelect = COLUMN_FIELDS.map((f) => `${castExpr(f)} as ${f.column}`).join(",\n    ");
const setList = COLUMN_FIELDS.map((f) => `${f.column} = piv.${f.column}`).join(",\n    ");

const REFRESH_SQL = `
with ids as (select unnest($1::bigint[]) as id),
best as (
  select distinct on (o.account_id, o.field_key)
    o.id, o.account_id, o.field_key, o.value, o.source_name, o.source_kind,
    o.observed_at, o.event_date, o.date_basis, o.expires_at
  from observations o
  join ids on ids.id = o.account_id
  where o.status = 'active'
  order by o.account_id, o.field_key, o.precedence desc, o.observed_at desc, o.id desc
),
piv as (
  select ids.id as account_id,
    ${pivotSelect},
    coalesce(jsonb_object_agg(substr(field_key, 6), value #>> '{}')
      filter (where field_key like 'tech\\_%' and field_key <> 'tech_stack'), '{}'::jsonb) as competitor_tech,
    coalesce(jsonb_object_agg(field_key, ${UTC("expires_at")}) filter (where expires_at is not null), '{}'::jsonb) as signal_expires,
    coalesce(jsonb_object_agg(field_key, jsonb_build_object(
      'obs', best.id, 'src', source_name, 'kind', source_kind, 'at', ${UTC("observed_at")},
      'event', event_date, 'basis', date_basis, 'exp', ${UTC("expires_at")})) filter (where best.id is not null), '{}'::jsonb) as provenance
  from ids left join best on best.account_id = ids.id
  group by ids.id
)
update accounts a set
    ${setList},
    competitor_tech = piv.competitor_tech,
    signal_expires = piv.signal_expires,
    provenance = piv.provenance,
    updated_at = now()
from piv
where a.id = piv.account_id
  and a.provenance is distinct from piv.provenance
`;

/** Returns the number of accounts whose current values changed. */
export async function refreshCurrent(
  db: Kysely<Database> | Transaction<Database>,
  accountIds: (string | number)[],
): Promise<number> {
  const ids = accountIds.map(String).filter((id) => /^\d+$/.test(id)); // bigint ids only — inlined below
  if (ids.length === 0) return 0;
  const result = await sql.raw<never>(REFRESH_SQL.replace("$1", `'{${ids.join(",")}}'`)).execute(db);
  return Number(result.numAffectedRows ?? 0);
}
