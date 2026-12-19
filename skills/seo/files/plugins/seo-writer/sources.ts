import { projectSite } from "@graphed-plugins/seo-research/search-site";
import type { AppSql } from "@graphed/cloud-sdk";
import { z } from "zod";
import { keyword, searchEvidence, sourceSelection } from "./inputs.js";

export const metricsSchema = z.object({
  volume: z.number().nullable().catch(null),
  kd: z.number().nullable().catch(null),
  intent: z.string().nullable().catch(null),
  cpc: z.number().nullable().catch(null),
  searchConsole: searchEvidence.optional().catch(undefined),
});
export type KeywordMetrics = z.output<typeof metricsSchema>;
type SourceKeyword = KeywordMetrics & { keyword: string };
type Selection = z.output<typeof sourceSelection>;

export const keywordKey = (value: string) =>
  value.trim().replace(/\s+/g, " ").toLowerCase();

export function queueKeywords(
  selection: { source: Selection["source"]; keywords: string[] },
  rows: SourceKeyword[],
) {
  const available = new Map(rows.map((row) => [keywordKey(row.keyword), row]));
  return [...new Set(selection.keywords.map(keywordKey))].map((key) => {
    const match = available.get(key);
    if (selection.source !== "manual" && !match)
      throw new Error(`Keyword is no longer in the selected source: ${key}`);
    return { keyword: key, metrics: metricsSchema.parse(match ?? {}) };
  });
}

export async function getProject(sql: AppSql, projectId: string) {
  const [project] = await sql<{
    id: string;
    name: string;
    domain: string;
    about: string;
    location: number;
    language: string;
    gscSite: string | null;
  }>`
    SELECT id, name, domain, about, location, language, gsc_site AS "gscSite" FROM "seo-research".projects
    WHERE id = ${projectId} AND deleted_at IS NULL
  `;
  if (!project)
    throw new Error(
      "Set up seo-research or select an active seo-research project",
    );
  return { ...project, gscSite: projectSite(project.domain, project.gscSite) };
}

export async function readKeywordSources(
  sql: AppSql,
  projectId: string,
  listId?: string,
  limit = 100,
  offset = 0,
  runId?: string,
) {
  const project = await getProject(sql, projectId);
  const [lists, [report]] = await Promise.all([
    sql<{ id: string; name: string }>`
      SELECT id, name FROM "seo-research".keyword_lists
      WHERE project_id = ${projectId} AND deleted_at IS NULL ORDER BY name, id
    `,
    sql<{ runId: string; completedAt: string; result: string }>`
      SELECT run_id AS "runId", completed_at::text AS "completedAt", result::text
      FROM "seo-research".reports WHERE project_id = ${projectId} AND kind = 'keyword-gap'
        AND CASE WHEN ${runId ?? null}::text IS NULL THEN domain = ${project.domain} ELSE run_id = ${runId ?? null} END
      ORDER BY completed_at DESC, run_id DESC LIMIT 1
    `,
  ]);
  const list = listId ? lists.find(({ id }) => id === listId) : undefined;
  if (listId && !list)
    throw new Error("Keyword list does not exist for this project");
  const rows = list
    ? await sql<{ keyword: string; metrics: string }>`
    SELECT keyword, metrics::text FROM "seo-research".list_keywords
    WHERE project_id = ${projectId} AND list_id = ${list.id}
    ORDER BY keyword LIMIT ${limit + 1}::int OFFSET ${offset}::int
  `
    : [];
  const shortlist = z
    .object({ shortlist: z.array(z.json()) })
    .safeParse(report ? JSON.parse(report.result) : null);
  const shortlistEntries = (
    shortlist.success ? shortlist.data.shortlist : []
  ).flatMap((row) => {
    const parsed = metricsSchema
      .extend({
        keyword,
        score: z.number().optional(),
        fit: z.string().optional(),
        // Some saved reports name keyword difficulty `difficulty`, not `kd`.
        difficulty: metricsSchema.shape.kd,
      })
      .safeParse(row);
    if (!parsed.success) return [];
    const { difficulty, ...entry } = parsed.data;
    return [{ ...entry, kd: entry.kd ?? difficulty }];
  });
  return {
    lists,
    list: list
      ? {
          ...list,
          keywords: rows.slice(0, limit).map((row) => ({
            keyword: row.keyword,
            ...metricsSchema.parse(JSON.parse(row.metrics)),
          })),
          nextOffset: rows.length > limit ? offset + limit : null,
        }
      : null,
    shortlist: report
      ? {
          runId: report.runId,
          completedAt: report.completedAt,
          keywords: shortlistEntries,
        }
      : null,
  };
}

export async function resolveQueueKeywords(
  sql: AppSql,
  projectId: string,
  selection: Selection,
) {
  if (selection.source === "manual") return queueKeywords(selection, []);
  if (selection.source === "shortlist") {
    const { shortlist } = await readKeywordSources(
      sql,
      projectId,
      undefined,
      undefined,
      undefined,
      selection.runId,
    );
    if (selection.runId && !shortlist)
      throw new Error("This keyword-gap report is no longer available");
    return queueKeywords(selection, shortlist?.keywords ?? []);
  }
  const keys = selection.keywords.map(keywordKey);
  const rows = await sql<{ keyword: string; metrics: string }>`
    SELECT k.keyword, k.metrics::text FROM "seo-research".list_keywords k
    JOIN "seo-research".keyword_lists l ON l.project_id = k.project_id AND l.id = k.list_id
    WHERE k.project_id = ${projectId} AND k.list_id = ${selection.listId} AND l.deleted_at IS NULL
      AND lower(regexp_replace(trim(k.keyword), '[[:space:]]+', ' ', 'g'))
        IN (SELECT jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
  `;
  return queueKeywords(
    selection,
    rows.map((row) => ({
      keyword: row.keyword,
      ...metricsSchema.parse(JSON.parse(row.metrics)),
    })),
  );
}
