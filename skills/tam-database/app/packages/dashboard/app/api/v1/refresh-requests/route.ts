import { z } from "zod";
import { getTeamDb, teamWrite } from "@app/core";
import { FIELD_BY_KEY } from "@app/core/tam/fields";
import { withReader } from "@/lib/api";

export const dynamic = "force-dynamic";

// POST /api/v1/refresh-requests {account_ids:[…], fields:[…], requested_by, note}
// Files a request for an ADMIN to review. It never starts enrichment. At most MAX_OPEN unfinished requests per key.
const MAX_OPEN = 500;
const UNFINISHED = ["open", "queued", "running"];
const Body = z.object({
  account_ids: z.array(z.union([z.string().regex(/^\d+$/), z.number().int().positive()])).min(1).max(200),
  fields: z.array(z.string().refine((f) => FIELD_BY_KEY.has(f), "unknown field")).min(1).max(20),
  requested_by: z.string().trim().min(1).max(120),
  note: z.string().max(1000).optional(),
});

export const POST = withReader(async (req, key) => {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, { status: 400 });
  const b = parsed.data;
  const open = await getTeamDb().selectFrom("refresh_requests").select((eb) => eb.fn.countAll<string>().as("n")).where("api_key_id", "=", key.id).where("status", "in", UNFINISHED).executeTakeFirst();
  if (Number(open?.n ?? 0) >= MAX_OPEN) return Response.json({ error: `this key has ${MAX_OPEN} unfinished refresh requests; wait for an admin to work them` }, { status: 429 });
  const row = await teamWrite((trx) =>
    trx.insertInto("refresh_requests").values({ account_ids: b.account_ids.map(String), fields: b.fields, requested_by: `${b.requested_by} (via ${key.name})`, note: b.note ?? null, api_key_id: key.id }).returning(["id", "status"]).executeTakeFirstOrThrow(),
  );
  return Response.json({ request: row, note: "Queued for admin review. No provider was called." }, { status: 202 });
});
