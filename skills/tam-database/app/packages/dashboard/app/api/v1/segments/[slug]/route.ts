import { getTeamDb } from "@app/core";
import { redactAccount } from "@app/core/tam/apikeys";
import { parseFilters, searchAccounts, showsCustomers } from "@app/core/tam/query";
import { getSegment } from "@app/core/tam/segments";
import { forbidden, hasScope, paging, withReader } from "@/lib/api";

export const dynamic = "force-dynamic";

// GET /api/v1/segments/:slug?page=1&limit=50 — the segment definition + one page of its accounts
export const GET = withReader(async (req, key, { params }) => {
  const db = getTeamDb();
  const seg = await getSegment(db, params.slug);
  if (!seg) return Response.json({ error: "not found" }, { status: 404 });
  const parsed = parseFilters(seg.filters as Record<string, unknown>);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  if (showsCustomers(parsed.filters) && !hasScope(key, "customers")) return forbidden("customers", "a segment that shows current customers");
  const pg = paging(new URL(req.url).searchParams);
  if (pg instanceof Response) return pg;
  const res = await searchAccounts(db, parsed.filters, pg.page, pg.limit);
  const accounts = hasScope(key, "contacts") ? res.rows : res.rows.map((r) => redactAccount(r));
  return Response.json({ segment: seg, total: res.total, page: res.page, limit: res.limit, accounts });
});
