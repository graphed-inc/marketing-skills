import type { Kysely } from "kysely";

// Reserved: this number held a sheet-specific migration that was removed before the public release.
// It does nothing; it only keeps the numbering of the later migrations.
export async function up(_db: Kysely<unknown>): Promise<void> {}

export async function down(_db: Kysely<unknown>): Promise<void> {}
