import { randomUUID } from "node:crypto";
import type { AppSql, AppTools } from "@graphed/cloud-sdk";
import type { z } from "zod";
import { briefSchema } from "./brief.js";
import { storedDraftSchema } from "./draft.js";
import { searchEvidence, voice, type sourceSelection } from "./inputs.js";
import { readSearchEvidence } from "./search-evidence.js";
import { getProject, resolveQueueKeywords } from "./sources.js";
import type { drafts, profiles, queue } from "./tables.js";

export async function readItem(sql: AppSql, projectId: string, itemId: string) {
  const [item] = await sql<
    Pick<typeof queue.$inferSelect, "id" | "keyword" | "status"> & {
      searchConsole: string | null;
    }
  >`
    SELECT id, keyword, status, (metrics->'searchConsole')::text AS "searchConsole" FROM "seo-writer".queue
    WHERE project_id = ${projectId} AND id = ${itemId} AND removed_at IS NULL
  `;
  if (!item) throw new Error("Queue item does not exist for this project");
  const { searchConsole, ...saved } = item;
  const evidence = searchConsole
    ? searchEvidence.safeParse(JSON.parse(searchConsole)).data
    : undefined;
  return { ...saved, ...(evidence ? { searchConsole: evidence } : {}) };
}

export async function latestBrief(
  sql: AppSql,
  itemId: string,
  briefId?: string,
) {
  const [brief] = await sql<{
    id: string;
    itemId: string;
    result: string;
    createdAt: string;
  }>`
    SELECT id, item_id AS "itemId", result::text, created_at::text AS "createdAt"
    FROM "seo-writer".briefs WHERE item_id = ${itemId} AND (${briefId ?? null}::text IS NULL OR id = ${briefId ?? null})
    ORDER BY created_at DESC, id DESC LIMIT 1
  `;
  return brief
    ? { ...brief, result: briefSchema.parse(JSON.parse(brief.result)) }
    : null;
}

type DraftRow = Omit<typeof drafts.$inferSelect, "result"> & { result: string };

export async function latestDraft(
  sql: AppSql,
  itemId: string,
  draftId?: string,
) {
  const [draft] = await sql<DraftRow>`
    SELECT id, item_id AS "itemId", brief_id AS "briefId", version, result::text,
      remote_id AS "remoteId", remote_url AS "remoteUrl", remote_cms AS "remoteCms", remote_connection AS "remoteConnection", push_attempt AS "pushAttempt",
      pushed_at::text AS "pushedAt", created_at::text AS "createdAt"
    FROM "seo-writer".drafts WHERE item_id = ${itemId} AND (${draftId ?? null}::text IS NULL OR id = ${draftId ?? null})
    ORDER BY version DESC LIMIT 1
  `;
  return draft
    ? { ...draft, result: storedDraftSchema.parse(JSON.parse(draft.result)) }
    : null;
}

export async function readProfile(sql: AppSql, projectId: string) {
  const [row] = await sql<
    Pick<typeof profiles.$inferSelect, "cms" | "cmsConnection"> & {
      voice: string;
    }
  >`
    SELECT voice::text, cms, cms_connection AS "cmsConnection"
    FROM "seo-writer".profiles WHERE project_id = ${projectId}
  `;
  return row ? { ...row, voice: voice.parse(JSON.parse(row.voice)) } : null;
}

export async function addQueue(
  sql: AppSql,
  projectId: string,
  selection: z.output<typeof sourceSelection>,
  priority: number,
  warehouse?: Pick<AppTools["warehouse"], "query">,
) {
  const project = await getProject(sql, projectId);
  const found = await resolveQueueKeywords(sql, projectId, selection);
  const period =
    selection.source === "manual" ? selection.searchConsole : undefined;
  const evidence =
    period && warehouse
      ? await readSearchEvidence(
          warehouse,
          project,
          found.map(({ keyword }) => keyword),
          period,
        )
      : undefined;
  const rows = found.map((row) => {
    const searchConsole = evidence?.get(row.keyword);
    return searchConsole
      ? { ...row, metrics: { ...row.metrics, searchConsole } }
      : row;
  });
  const keyed = rows.map((row) => ({ ...row, id: randomUUID() }));
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`seo-writer:queue:${projectId}`}))`;
  if (evidence?.size)
    await sql`
      UPDATE "seo-writer".queue AS q
      SET metrics = q.metrics || jsonb_build_object('searchConsole', k.metrics->'searchConsole')
      FROM jsonb_to_recordset(${JSON.stringify(keyed)}::jsonb) AS k(keyword text, metrics jsonb)
      WHERE q.project_id = ${projectId} AND q.keyword = k.keyword AND q.removed_at IS NULL
        AND k.metrics->'searchConsole' IS NOT NULL
    `;
  const additions = await sql<{ id: string; keyword: string }>`
    INSERT INTO "seo-writer".queue (id, project_id, keyword, metrics, source, priority)
    SELECT k.id, ${projectId}, k.keyword, k.metrics, ${selection.source}, ${priority}::int
    FROM jsonb_to_recordset(${JSON.stringify(keyed)}::jsonb) AS k(id text, keyword text, metrics jsonb)
    WHERE NOT EXISTS (
      SELECT 1 FROM "seo-writer".queue q
      WHERE q.project_id = ${projectId} AND q.keyword = k.keyword AND q.removed_at IS NULL
    ) RETURNING id, keyword
  `;
  const stored = await sql<{ id: string; keyword: string }>`
    SELECT id, keyword FROM "seo-writer".queue WHERE project_id = ${projectId} AND removed_at IS NULL
      AND keyword IN (SELECT jsonb_array_elements_text(${JSON.stringify(rows.map(({ keyword }) => keyword))}::jsonb))
  `;
  const order = new Map(rows.map(({ keyword }, index) => [keyword, index]));
  return {
    items: stored.sort(
      (a, b) => (order.get(a.keyword) ?? 0) - (order.get(b.keyword) ?? 0),
    ),
    added: additions.length,
  };
}
