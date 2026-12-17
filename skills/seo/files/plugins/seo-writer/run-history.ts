import type { AppSql } from "@graphed/cloud-sdk";
import type { runs } from "./tables.js";

export function readRuns(
  sql: AppSql,
  projectId: string,
  runId: string | null,
  limit: number,
  offset = 0,
) {
  return sql<typeof runs.$inferSelect>`
    SELECT id, run_id AS "runId", project_id AS "projectId", item_id AS "itemId", kind, status, error,
      scheduled_day::text AS "scheduledDay", started_at::text AS "startedAt", finished_at::text AS "finishedAt"
    FROM "seo-writer".runs WHERE project_id = ${projectId} AND (${runId}::text IS NULL OR run_id = ${runId})
    ORDER BY started_at DESC, id DESC LIMIT ${limit}::int OFFSET ${offset}::int
  `;
}
