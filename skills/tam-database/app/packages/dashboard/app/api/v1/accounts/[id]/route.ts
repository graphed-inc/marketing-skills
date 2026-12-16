import { getTeamDb } from "@app/core";
import { redactDetail } from "@app/core/tam/apikeys";
import { getAccountDetail } from "@app/core/tam/query";
import { forbidden, hasScope, withReader } from "@/lib/api";

export const dynamic = "force-dynamic";

// GET /api/v1/accounts/:id — current values, provenance, every observation (evidence), runs, refresh requests.
// Contacts and recent website events only for keys with the contacts scope; customers only with the customers scope.
export const GET = withReader(async (_req, key, { params }) => {
  const d = await getAccountDetail(getTeamDb(), params.id);
  if (!d) return Response.json({ error: "not found" }, { status: 404 });
  if (d.account.crm_lifecycle === "customer" && !hasScope(key, "customers")) return forbidden("customers", "a current customer's record");
  return Response.json(hasScope(key, "contacts") ? d : redactDetail(d));
});
