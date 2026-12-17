import { withStepContext } from "@graphed/cloud-sdk";
import type { Project } from "../projects.js";

export async function readTracked(project: Project, scheduled = false) {
  "use step";
  return withStepContext(async ({ sql }) => {
    if (scheduled) {
      const rows = await sql<{ keyword: string; checkedAt: number | null }>`
        WITH tracked AS (
          SELECT keyword FROM tracked_keywords WHERE project_id = ${project.id}
            AND domain = ${project.domain} AND location = ${project.location}::int
            AND language = ${project.language}
        ), attempts AS (
          SELECT attempt->>'keyword' AS keyword, max(completed_at) AS checked_at
          FROM reports
          CROSS JOIN LATERAL jsonb_array_elements(
            coalesce(result->'ranks', '[]'::jsonb) || coalesce(result->'errors', '[]'::jsonb)
          ) AS attempt
          WHERE project_id = ${project.id} AND kind = 'check-ranks' AND domain = ${project.domain}
            AND input->>'location' = ${String(project.location)} AND input->>'language' = ${project.language}
          GROUP BY attempt->>'keyword'
        )
        SELECT tracked.keyword, extract(epoch FROM checked_at)::float8 AS "checkedAt"
        FROM tracked LEFT JOIN attempts USING (keyword)
        ORDER BY tracked.keyword
      `;
      return rows
        .sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0))
        .map(({ keyword }) => keyword);
    }
    const rows = await sql<{ keyword: string }>`
      SELECT keyword FROM tracked_keywords WHERE project_id = ${project.id}
        AND domain = ${project.domain} AND location = ${project.location}::int
        AND language = ${project.language} ORDER BY keyword
    `;
    return rows.map(({ keyword }) => keyword);
  });
}
