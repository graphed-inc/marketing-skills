import { projectSite } from "./search-site.js";
import type { AppSql } from "@graphed/cloud-sdk";
import {
  defaultProjectId,
  projectDetails,
  projectFields,
  type SeoSettings,
} from "./inputs.js";
import { z } from "zod";

export const projectSchema = z.object({
  ...projectFields,
  ...projectDetails,
  id: z.string(),
});
export type Project = z.output<typeof projectSchema>;
type Row = Omit<Project, "competitors" | "brandTerms"> & {
  competitors: string;
  brandTerms: string;
  deleted: boolean;
};

export function defaultProject(settings: SeoSettings): Project {
  return {
    id: defaultProjectId,
    name: settings.domain,
    domain: settings.domain,
    competitors: settings.competitors,
    location: settings.location,
    language: settings.language,
    about: "",
    brandTerms: [],
    gscSite: "auto",
    ga4Property: "auto",
  };
}

async function projectRows(sql: AppSql, id: string | null) {
  return sql<Row>`
    SELECT id, name, domain, competitors::text, location, language, about,
      brand_terms::text AS "brandTerms", gsc_site AS "gscSite", ga4_property AS "ga4Property",
      deleted_at IS NOT NULL AS deleted
    FROM "seo-research".projects
    WHERE (${id}::text IS NULL OR id = ${id})
    ORDER BY name, id
  `;
}

function parseProject(row: Row) {
  const project = projectSchema.parse({
    ...row,
    competitors: JSON.parse(row.competitors),
    brandTerms: JSON.parse(row.brandTerms),
  });
  project.gscSite = projectSite(project.domain, project.gscSite);
  return project;
}

export async function getProject(
  sql: AppSql,
  settings: SeoSettings,
  id: string,
) {
  const [row] = await projectRows(sql, id);
  if (!row && id === defaultProjectId) return defaultProject(settings);
  if (!row || row.deleted) throw new Error("Project not found");
  return parseProject(row);
}

export async function listProjects(sql: AppSql, settings: SeoSettings) {
  const rows = await projectRows(sql, null);
  const projects = rows.filter((row) => !row.deleted).map(parseProject);
  if (!rows.some((row) => row.id === defaultProjectId)) {
    projects.unshift(defaultProject(settings));
  }
  return projects;
}

export async function seedProject(sql: AppSql, settings: SeoSettings) {
  const project = defaultProject(settings);
  const inserted = await sql`
    INSERT INTO projects (id, name, domain, competitors, location, language)
    VALUES (${project.id}, ${project.name}, ${project.domain},
      ${JSON.stringify(project.competitors)}::jsonb, ${project.location}::int, ${project.language})
    ON CONFLICT (id) DO NOTHING RETURNING id
  `;
  if (inserted.length)
    await addTracked(sql, project, settings.trackedKeywords ?? []);
}

export async function lockProject(sql: AppSql, id: string) {
  const rows =
    await sql`SELECT id FROM projects WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  return rows.length > 0;
}

export async function addTracked(
  sql: AppSql,
  project: Project,
  keywords: string[],
) {
  if (!keywords.length) return 0;
  const rows = await sql`
    INSERT INTO tracked_keywords (project_id, domain, location, language, keyword)
    SELECT ${project.id}, ${project.domain}, ${project.location}::int, ${project.language}, keyword
    FROM jsonb_array_elements_text(${JSON.stringify([...new Set(keywords)])}::jsonb) AS terms(keyword)
    ORDER BY keyword
    ON CONFLICT (project_id, domain, location, language, keyword) DO NOTHING RETURNING id
  `;
  return rows.length;
}

export async function updateProjectRecord(
  sql: AppSql,
  previous: Project,
  changes: Partial<Omit<Project, "id">>,
) {
  const {
    name,
    domain,
    competitors,
    location,
    language,
    about,
    brandTerms,
    gscSite,
    ga4Property,
  } = {
    ...previous,
    ...changes,
  };
  await sql`
  UPDATE projects SET name = ${name}, domain = ${domain}, competitors = ${JSON.stringify(competitors)}::jsonb,
    location = ${location}::int, language = ${language}, about = ${about},
    brand_terms = ${JSON.stringify(brandTerms)}::jsonb, gsc_site = ${projectSite(domain, gscSite)}, ga4_property = ${ga4Property}
  WHERE id = ${previous.id}
`;
  if (
    previous.domain !== domain ||
    previous.location !== location ||
    previous.language !== language
  ) {
    await sql`
    DELETE FROM daily_positions WHERE tracked_id IN
      (SELECT id FROM tracked_keywords WHERE project_id = ${previous.id})
  `;
    await sql`
    DELETE FROM tracked_keywords AS duplicate USING tracked_keywords AS previous
    WHERE duplicate.project_id = ${previous.id} AND previous.project_id = duplicate.project_id
      AND duplicate.keyword = previous.keyword AND duplicate.id > previous.id
  `;
    await sql`
    UPDATE tracked_keywords SET domain = ${domain}, location = ${location}::int, language = ${language}
    WHERE project_id = ${previous.id}
  `;
  }
}
