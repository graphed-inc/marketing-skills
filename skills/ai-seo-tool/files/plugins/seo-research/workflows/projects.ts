import { withStepContext, type StepContext } from "@graphed/cloud-sdk";
import type { z } from "zod";
import type {
  createProjectInput,
  projectInput,
  SeoSettings,
  trackKeywordsInput,
  updateProjectInput,
  searchConsoleInput,
} from "../inputs.js";
import {
  addTracked,
  getProject,
  lockProject,
  seedProject,
  updateProjectRecord,
} from "../projects.js";
import { topQueries } from "../search-console.js";

export async function createProject(
  input: z.output<typeof createProjectInput>,
) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      await seedProject(sql, settings);
      const {
        projectId,
        name,
        domain,
        competitors = [],
        location = settings.location,
        language = settings.language,
      } = input;
      await sql`
      INSERT INTO projects (id, name, domain, competitors, location, language)
      VALUES (${projectId}, ${name}, ${domain}, ${JSON.stringify(competitors)}::jsonb, ${location}::int, ${language})
      ON CONFLICT (id) DO NOTHING
    `;
      return getProject(sql, settings, projectId);
    },
  );
}

export async function updateProject(
  input: z.output<typeof updateProjectInput>,
) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      await seedProject(sql, settings);
      if (!(await lockProject(sql, input.projectId)))
        throw new Error("Project not found");
      const previous = await getProject(sql, settings, input.projectId);
      await updateProjectRecord(sql, previous, input);
      return getProject(sql, settings, input.projectId);
    },
  );
}

export async function deleteProject({
  projectId,
}: z.output<typeof projectInput>) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      await seedProject(sql, settings);
      await sql`UPDATE projects SET deleted_at = now() WHERE id = ${projectId} AND deleted_at IS NULL`;
      await sql`DELETE FROM tracked_keywords WHERE project_id = ${projectId}`;
      await sql`DELETE FROM keyword_lists WHERE project_id = ${projectId}`;
      return { projectId };
    },
  );
}

export async function addTrackedKeywords(
  input: z.output<typeof trackKeywordsInput>,
) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      await seedProject(sql, settings);
      if (!(await lockProject(sql, input.projectId)))
        throw new Error("Project not found");
      return {
        added: await addTracked(
          sql,
          await getProject(sql, settings, input.projectId),
          input.keywords,
        ),
      };
    },
  );
}

export async function removeTrackedKeywords(
  input: z.output<typeof trackKeywordsInput>,
) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      await seedProject(sql, settings);
      const rows = await sql`
      DELETE FROM tracked_keywords WHERE project_id = ${input.projectId}
        AND keyword IN (SELECT jsonb_array_elements_text(${JSON.stringify(input.keywords)}::jsonb))
      RETURNING id
    `;
      return { removed: rows.length };
    },
  );
}

export async function importTrackedKeywords(
  input: z.output<typeof searchConsoleInput>,
) {
  "use step";
  return withStepContext(
    async ({ sql, settings, tools }: StepContext<SeoSettings>) => {
      const project = await getProject(sql, settings, input.projectId);
      const result = await topQueries(tools.warehouse, {
        ...input,
        ...project,
        sort: "impressions",
      });
      if (!result.connected) return { connected: false, imported: 0 };
      await seedProject(sql, settings);
      if (!(await lockProject(sql, input.projectId)))
        throw new Error("Project not found");
      const current = await getProject(sql, settings, input.projectId);
      if (current.domain !== project.domain)
        throw new Error("Project domain changed during import");
      const { keyword } = await import("../inputs.js");
      const terms = result.data.flatMap(({ query }) => {
        const parsed = keyword.safeParse(query);
        return parsed.success ? [parsed.data] : [];
      });
      return {
        connected: true,
        imported: await addTracked(sql, current, terms),
      };
    },
  );
}
