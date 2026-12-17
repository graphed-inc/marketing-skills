import type { AppSql } from "@graphed/cloud-sdk";

export async function spentToday(
  sql: AppSql,
  projectId: string,
  includeReservations = false,
) {
  const [row] = await sql<{ micros: string }>`
    SELECT coalesce(sum(coalesce(billed_micros,
      CASE WHEN ${includeReservations}::boolean AND status = 'reserved' THEN estimated_micros END)), 0)::text AS micros
    FROM "seo-writer".tool_calls WHERE project_id = ${projectId}
      AND called_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
  `;
  return Number(row?.micros ?? 0);
}
