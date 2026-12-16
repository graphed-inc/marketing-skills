import { createHash, randomBytes } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { Database } from "../db/types";

// Bearer keys for the read API (/api/v1/*). Stored as sha256 hashes; the plaintext
// is shown once at creation. The only role is "reader": the API exposes no write,
// enrichment or SQL surface, so a key can read and file refresh requests, nothing else.
//
// Scopes (migration 0023) widen what a reader key sees; a key without them gets company data only:
//   contacts   people: contact names, emails and LinkedIn URLs, named hires / champions / signups,
//              recent website events, and the "sequence" export
//   customers  filters that show current customers (crm_exclude=none, crm_stage=customer)
// Keys may expire (expires_at); last_used_at is written at most once a minute.

export const API_SCOPES = ["contacts", "customers"] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export type ApiKey = { id: string; name: string; scopes: ApiScope[] };

const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const LAST_USED_EVERY_MS = 60_000;

export function parseScopes(raw: string | null | undefined): ApiScope[] {
  const out = new Set<ApiScope>();
  for (const s of (raw ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
    if (!(API_SCOPES as readonly string[]).includes(s)) throw new Error(`unknown scope "${s}" (known: ${API_SCOPES.join(", ")})`);
    out.add(s as ApiScope);
  }
  return [...out];
}

export async function createApiKey(
  db: Kysely<Database>,
  name: string,
  by: string,
  opts: { scopes?: ApiScope[]; expiresAt?: Date | null } = {},
): Promise<{ id: string; key: string; scopes: ApiScope[]; expiresAt: Date | null }> {
  const key = `tam_${randomBytes(24).toString("base64url")}`;
  const scopes = parseScopes((opts.scopes ?? []).join(","));
  const expiresAt = opts.expiresAt ?? null;
  if (expiresAt && !(expiresAt.getTime() > Date.now())) throw new Error("expiry must be in the future");
  const row = await db
    .insertInto("api_keys")
    .values({ name, role: "reader", key_prefix: key.slice(0, 10), key_hash: hash(key), created_by: by, scopes, expires_at: expiresAt })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id: row.id, key, scopes, expiresAt };
}

export async function verifyApiKey(db: Kysely<Database>, header: string | null): Promise<ApiKey | null> {
  const m = /^Bearer\s+(tam_[A-Za-z0-9_-]{20,})$/.exec(header?.trim() ?? "");
  if (!m) return null;
  const row = await db
    .selectFrom("api_keys")
    .select(["id", "name", "role", "scopes", "expires_at", "last_used_at"])
    .where("key_hash", "=", hash(m[1]))
    .where("revoked_at", "is", null)
    .executeTakeFirst();
  if (!row || row.role !== "reader") return null;
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return null;
  if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() >= LAST_USED_EVERY_MS) {
    // Conditional, so concurrent requests write it once; a failure here never blocks the read.
    await db
      .updateTable("api_keys")
      .set({ last_used_at: sql`now()` })
      .where("id", "=", row.id)
      .where((eb) => eb.or([eb("last_used_at", "is", null), eb("last_used_at", "<", sql<Date>`now() - interval '1 minute'`)]))
      .execute()
      .catch(() => {});
  }
  const scopes = (row.scopes ?? []).filter((s): s is ApiScope => (API_SCOPES as readonly string[]).includes(s));
  return { id: row.id, name: row.name, scopes };
}

// ---- what a key without a scope may not see ---------------------------------------------------------------

/** Account columns that name a person. Blanked for keys without the contacts scope. */
export const PERSON_ACCOUNT_FIELDS = ["money_hire_name", "champion_name", "signup_name", "signup_email"] as const;

export function redactAccount<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row };
  for (const k of PERSON_ACCOUNT_FIELDS) if (k in out) out[k] = null;
  return out as T;
}

/**
 * An account detail (query.ts getAccountDetail) without people: no contacts, no web events, no person
 * observations, and no saved request results (a request's result lists the people its contact lookup found).
 */
export function redactDetail<T extends { account: Record<string, unknown>; observations: { field_key: string }[]; contacts: unknown[]; recent: unknown[]; requests?: Record<string, unknown>[] }>(d: T): T {
  const person = new Set<string>(PERSON_ACCOUNT_FIELDS);
  const out = { ...d, account: redactAccount(d.account), observations: d.observations.filter((o) => !person.has(o.field_key)), contacts: [], recent: [] };
  if (d.requests) out.requests = d.requests.map((r) => ({ ...r, result: null }));
  return out;
}
