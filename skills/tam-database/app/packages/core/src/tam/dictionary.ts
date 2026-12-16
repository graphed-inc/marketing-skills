import { sql, type Kysely } from "kysely";
import type { Database } from "../db/types";
import { FIELDS, SOURCE_PRECEDENCE } from "./fields";

const PRECEDENCE_TEXT = (kind: string) =>
  kind === "classification"
    ? `manual ${SOURCE_PRECEDENCE.manual} > curated TAM sheet ${SOURCE_PRECEDENCE.curated_import} > provider ${SOURCE_PRECEDENCE.provider} > bulk export ${SOURCE_PRECEDENCE.bulk_export} > AI-proposed ${SOURCE_PRECEDENCE.ai_proposed}; ties → newest observation`
    : `manual ${SOURCE_PRECEDENCE.manual} > curated sheet = provider ${SOURCE_PRECEDENCE.provider} (newest wins) > bulk export ${SOURCE_PRECEDENCE.bulk_export} > AI-proposed ${SOURCE_PRECEDENCE.ai_proposed}`;

/** Upserts field_definitions from the code registry (run on every deploy). */
export async function syncFieldDefinitions(db: Kysely<Database>): Promise<number> {
  for (const f of FIELDS) {
    const row = {
      key: f.key,
      label: f.label,
      type: f.type,
      column_name: f.column,
      field_group: f.group,
      meaning: f.meaning,
      units: f.units ?? null,
      allowed_values: f.allowedValues ? JSON.stringify(f.allowedValues) : null,
      kind: f.kind,
      freshness_days: f.freshnessDays,
      window_days: f.windowDays ?? null,
      date_basis: f.dateBasis,
      source_precedence: PRECEDENCE_TEXT(f.kind),
      version: f.version,
    };
    await db
      .insertInto("field_definitions")
      .values(row)
      .onConflict((oc) => oc.column("key").doUpdateSet({ ...row, updated_at: sql`now()` }))
      .execute();
  }
  return FIELDS.length;
}
