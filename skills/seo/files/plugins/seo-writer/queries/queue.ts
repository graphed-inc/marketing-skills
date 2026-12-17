import { query } from "@graphed/cloud-sdk";
import {
  itemStatus,
  projectInput,
  pageInput,
  type WriterContext,
} from "../inputs.js";
import { getProject } from "../sources.js";
import { metricsSchema, type KeywordMetrics } from "../sources.js";
import type { z } from "zod";

type QueueRow = {
  id: string;
  keyword: string;
  source: string;
  metrics: KeywordMetrics;
  priority: number;
  status: z.output<typeof itemStatus>;
  lastError: string | null;
  activeRun: string | null;
  createdAt: string;
  updatedAt: string;
  brief: {
    id: string;
    intent: string;
    angle: string;
    targetWords: number;
  } | null;
  draft: {
    id: string;
    briefId: string;
    title: string;
    slug: string;
    wordCount: number;
    version: number;
    remoteId: string | null;
    remoteUrl: string | null;
  } | null;
};

export default query(
  {
    input: projectInput.extend({ ...pageInput, status: itemStatus.optional() }),
  },
  async (input, ctx: Pick<WriterContext, "settings" | "sql">) => {
    const project = await getProject(
      ctx.sql,
      input.projectId ?? ctx.settings.projectId,
    );
    const rows = await ctx.sql<
      Omit<QueueRow, "metrics" | "brief" | "draft"> & {
        metrics: string;
        brief: string | null;
        draft: string | null;
      }
    >`
    SELECT q.id, q.keyword, q.source, q.metrics::text, q.priority, q.status,
      q.last_error AS "lastError", r.run_id AS "activeRun", q.created_at::text AS "createdAt", q.updated_at::text AS "updatedAt",
      b.summary::text AS brief, d.summary::text AS draft
    FROM "seo-writer".queue q
    LEFT JOIN "seo-writer".runs r ON r.id = q.active_run
      AND q.updated_at >= now() - interval '1 hour'
      AND NOT EXISTS (
        SELECT 1 FROM workflow.workflow_runs AS run
        WHERE run.id = r.run_id AND run.status IN ('completed', 'failed', 'cancelled')
      )
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object('id', id, 'intent', result->'intent', 'angle', result->'angle',
        'targetWords', result->'targetWords') AS summary
      FROM "seo-writer".briefs WHERE item_id = q.id ORDER BY created_at DESC, id DESC LIMIT 1
    ) b ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object('id', id, 'briefId', brief_id, 'title', result->'title', 'slug', result->'slug',
        'wordCount', result->'wordCount', 'version', version, 'remoteId', remote_id, 'remoteUrl', remote_url) AS summary
      FROM "seo-writer".drafts WHERE item_id = q.id ORDER BY version DESC LIMIT 1
    ) d ON true
    WHERE q.project_id = ${project.id} AND q.removed_at IS NULL
      AND (${input.status ?? null}::text IS NULL OR q.status = ${input.status ?? null})
    ORDER BY q.priority, q.created_at, q.id LIMIT ${input.limit + 1}::int OFFSET ${input.offset}::int
  `;
    return {
      projectId: project.id,
      items: rows.slice(0, input.limit).map(
        (row): QueueRow => ({
          ...row,
          metrics: metricsSchema.parse(JSON.parse(row.metrics)),
          brief: row.brief ? JSON.parse(row.brief) : null,
          draft: row.draft ? JSON.parse(row.draft) : null,
        }),
      ),
      nextOffset: rows.length > input.limit ? input.offset + input.limit : null,
    };
  },
);
