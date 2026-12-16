import { getTeamDb } from "@app/core";
import { redactAccount } from "@app/core/tam/apikeys";
import { missingSummary, parseFilters, searchAccounts, showsCustomers } from "@app/core/tam/query";
import { forbidden, hasScope, paging, withReader } from "@/lib/api";

export const dynamic = "force-dynamic";

// GET /api/v1/accounts?segment=ecommerce&revenue_min=2000000&page=1&limit=50
export const GET = withReader(async (req, key) => {
  const sp = new URL(req.url).searchParams;
  const parsed = parseFilters(sp);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  if (showsCustomers(parsed.filters) && !hasScope(key, "customers")) return forbidden("customers", "a filter that shows current customers");
  const pg = paging(sp);
  if (pg instanceof Response) return pg;
  const db = getTeamDb();
  const [res, gaps] = await Promise.all([searchAccounts(db, parsed.filters, pg.page, pg.limit), missingSummary(db, parsed.filters)]);
  const accounts = hasScope(key, "contacts") ? res.rows : res.rows.map((r) => redactAccount(r));
  return Response.json({ filters: parsed.filters, total: res.total, page: res.page, limit: res.limit, query_ms: res.ms, gaps, accounts });
});
