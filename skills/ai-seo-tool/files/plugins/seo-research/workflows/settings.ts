import { withStepContext, type AppSql, type StepContext } from "@graphed/cloud-sdk";
import type { SeoSettings } from "../inputs.js";
import { getProject, listProjects, seedProject } from "../projects.js";

export async function readProject(projectId: string) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      await seedProject(sql, settings);
      return getProject(sql, settings, projectId);
    },
  );
}

export async function scheduledProjects() {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      await seedProject(sql, settings);
      return leastRecentlyChecked(sql, settings, "check-ranks");
    },
  );
}

export async function auditProjects() {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      if (!settings.weeklyAudit) return [];
      await seedProject(sql, settings);
      return leastRecentlyChecked(sql, settings, "site-audit");
    },
  );
}

async function leastRecentlyChecked(
  sql: AppSql,
  settings: SeoSettings,
  kind: "check-ranks" | "site-audit",
) {
  const projects = await listProjects(sql, settings);
  const history = await sql<{ projectId: string; checkedAt: number }>`
    SELECT project_id AS "projectId", extract(epoch FROM max(completed_at))::float8 AS "checkedAt"
    FROM reports
    WHERE kind = ${kind}
      AND (result->'ranks'->0 IS NOT NULL OR result->'errors'->0 IS NOT NULL
        OR result->'speed'->0 IS NOT NULL)
    GROUP BY project_id
  `;
  const checkedAt = new Map(history.map((row) => [row.projectId, row.checkedAt]));
  // Keep the project list's name and ID order when two checks are equally old.
  return projects.sort((a, b) =>
    (checkedAt.get(a.id) ?? 0) - (checkedAt.get(b.id) ?? 0),
  );
}
