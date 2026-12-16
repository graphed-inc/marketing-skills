import type { Kysely, Transaction } from "kysely";
import type { Database } from "../db/types";
import { filtersToParams, parseFilters, type Filters } from "./query";

// Saved segments: a named, versioned filter definition. Saving the same slug with
// different filters bumps the version and keeps the old one in segment_versions.

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "segment";
}

export async function saveSegment(
  trx: Transaction<Database>,
  input: { name: string; description?: string | null; filters: Filters; by: string },
): Promise<{ id: string; slug: string; version: number }> {
  // Filters arrive already parsed (booleans, arrays); round-trip through the query-string form to validate.
  const parsed = parseFilters(filtersToParams(input.filters));
  if (!parsed.ok) throw new Error(parsed.error);
  const filters = parsed.filters;
  const slug = slugify(input.name);
  const existing = await trx.selectFrom("segments").select(["id", "version", "filters"]).where("slug", "=", slug).executeTakeFirst();
  if (!existing) {
    const row = await trx
      .insertInto("segments")
      .values({ slug, name: input.name, description: input.description ?? null, filters: JSON.stringify(filters), created_by: input.by })
      .returning(["id", "version"])
      .executeTakeFirstOrThrow();
    await trx.insertInto("segment_versions").values({ segment_id: row.id, version: 1, filters: JSON.stringify(filters), created_by: input.by }).execute();
    return { id: row.id, slug, version: 1 };
  }
  if (JSON.stringify(existing.filters) === JSON.stringify(filters)) return { id: existing.id, slug, version: existing.version };
  const version = existing.version + 1;
  await trx.updateTable("segments").set({ version, filters: JSON.stringify(filters), name: input.name, description: input.description ?? null, updated_at: new Date() }).where("id", "=", existing.id).execute();
  await trx.insertInto("segment_versions").values({ segment_id: existing.id, version, filters: JSON.stringify(filters), created_by: input.by }).execute();
  return { id: existing.id, slug, version };
}

export async function getSegment(db: Kysely<Database>, slug: string) {
  return db.selectFrom("segments").selectAll().where("slug", "=", slug).executeTakeFirst();
}

export async function listSegments(db: Kysely<Database>) {
  return db.selectFrom("segments").selectAll().orderBy("updated_at", "desc").execute();
}
