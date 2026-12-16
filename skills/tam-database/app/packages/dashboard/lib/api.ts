import "server-only";
import { z } from "zod";
import { getDb } from "@app/core";
import { verifyApiKey, type ApiKey, type ApiScope } from "@app/core/tam/apikeys";
import { API_LIMITS, RateLimiter } from "@app/core/tam/rate-limit";

// /api/v1/* is the only public path (graphed.yaml). Every handler goes through
// withReader: no valid, unexpired reader key → 401; over the key's rate limit → 429
// (60 requests a minute, exports 10 an hour). Reads use the read-only team pool.
// What a key sees depends on its scopes (core/tam/apikeys.ts): without "contacts" no people,
// without "customers" no filter that shows current customers.

const limiter = new RateLimiter();

export function withReader(
  handler: (req: Request, key: ApiKey, ctx: { params: Record<string, string> }) => Promise<Response>,
  opts: { kind?: "export" } = {},
) {
  return async (req: Request, ctx: { params: Record<string, string> }): Promise<Response> => {
    const key = await verifyApiKey(getDb(), req.headers.get("authorization"));
    if (!key) return Response.json({ error: "unauthorized: send Authorization: Bearer <TAM_API_KEY> (a valid, unexpired key)" }, { status: 401, headers: { "www-authenticate": "Bearer" } });
    for (const kind of opts.kind ? (["read", opts.kind] as const) : (["read"] as const)) {
      const r = limiter.take(`${key.id}:${kind}`, API_LIMITS[kind]);
      if (!r.ok) {
        const what = kind === "export" ? "10 exports an hour" : "60 requests a minute";
        return Response.json({ error: `rate limited: this key may make ${what}` }, { status: 429, headers: { "retry-after": String(r.retryAfterSec) } });
      }
    }
    try {
      return await handler(req, key, ctx);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "error";
      const timeout = /statement timeout|canceling statement/i.test(msg);
      return Response.json({ error: timeout ? "query took too long — narrow the filters" : "internal error" }, { status: timeout ? 504 : 500 });
    }
  };
}

export const hasScope = (key: ApiKey, scope: ApiScope) => key.scopes.includes(scope);

export const forbidden = (scope: ApiScope, what: string) =>
  Response.json({ error: `forbidden: ${what} needs a key with the "${scope}" scope (admin keys create --scopes ${scope})` }, { status: 403 });

const Paging = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** page / limit from the query string; bad values → a 400 Response. */
export function paging(sp: URLSearchParams): { page: number; limit: number } | Response {
  const r = Paging.safeParse({ page: sp.get("page") ?? undefined, limit: sp.get("limit") ?? undefined });
  if (!r.success) return Response.json({ error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, { status: 400 });
  return r.data;
}
