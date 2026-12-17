import type { AppSql } from "@graphed/cloud-sdk";
import type { z } from "zod";
import { competitors } from "./inputs.js";
import { metrics, type listInput } from "./lists-shared.js";

export {
  listInput,
  createListInput,
  listCompetitorsInput,
  listKeywordsInput,
  removeListKeywordsInput,
} from "./lists-shared.js";

type List = {
  id: string;
  name: string;
  competitors: string;
  keywordCount: number;
};
type ListScope = z.output<typeof listInput>;

export async function readLists(
  sql: AppSql,
  projectId: string,
  listId: string | null = null,
) {
  const rows = await sql<List>`
    SELECT l.id, l.name, l.competitors::text, count(k.keyword)::int AS "keywordCount"
    FROM "seo-research".keyword_lists l
    LEFT JOIN "seo-research".list_keywords k ON k.project_id = l.project_id AND k.list_id = l.id
    WHERE l.project_id = ${projectId} AND l.deleted_at IS NULL
      AND (${listId}::text IS NULL OR l.id = ${listId})
    GROUP BY l.project_id, l.id ORDER BY l.name, l.id
  `;
  return rows.map((row) => ({
    ...row,
    competitors: competitors.parse(JSON.parse(row.competitors)),
  }));
}

export async function readList(sql: AppSql, { projectId, listId }: ListScope) {
  const [list] = await readLists(sql, projectId, listId);
  if (!list) return null;
  const rows = await sql<{ keyword: string; metrics: string; addedAt: string }>`
    SELECT keyword, metrics::text, added_at::text AS "addedAt" FROM "seo-research".list_keywords
    WHERE project_id = ${projectId} AND list_id = ${listId}
    ORDER BY keyword
  `;
  return {
    ...list,
    keywords: rows.map(({ metrics: value, ...row }) => ({
      ...row,
      ...metrics.parse(JSON.parse(value)),
    })),
  };
}

export async function lockList(sql: AppSql, { projectId, listId }: ListScope) {
  const rows = await sql`
    SELECT id FROM keyword_lists WHERE project_id = ${projectId} AND id = ${listId}
      AND deleted_at IS NULL FOR UPDATE
  `;
  return rows.length > 0;
}
