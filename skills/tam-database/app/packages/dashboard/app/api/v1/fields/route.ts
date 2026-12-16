import { getTeamDb } from "@app/core";
import { withReader } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = withReader(async () => {
  const fields = await getTeamDb().selectFrom("field_definitions").selectAll().orderBy("field_group").orderBy("key").execute();
  return Response.json({ fields });
});
