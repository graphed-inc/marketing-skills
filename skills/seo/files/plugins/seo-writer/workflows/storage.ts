import { withStepContext, type StepContext } from "@graphed/cloud-sdk";
import { FatalError, getWorkflowMetadata } from "workflow";
import type { WriterSettings } from "../inputs.js";
import {
  latestBrief,
  latestDraft,
  readItem,
  readProfile,
} from "../queue-storage.js";
import { claimSetupRun, saveSetupResult } from "../setup-storage.js";
import { setupVoice, type SetupState } from "../setup.js";
import { getProject } from "../sources.js";

export type Work = {
  projectId?: string;
  itemId?: string;
  attempt?: string;
  draftId?: string;
  refresh?: boolean;
};
export type RunKind = "brief" | "draft" | "voice" | "push";

export async function beginWork(input: Work, kind: RunKind) {
  "use step";
  const runId = getWorkflowMetadata().workflowRunId;
  return withStepContext(
    async ({ sql, settings }: StepContext<WriterSettings>) => {
      const projectId = input.projectId ?? settings.projectId;
      const project = await getProject(sql, projectId);
      const profile = await readProfile(sql, projectId);
      const key = `${runId}:${kind}:${input.itemId ?? ""}`;
      if (input.itemId) {
        const [claimed] = await sql`
        UPDATE "seo-writer".queue SET active_run = ${key}, updated_at = now()
        WHERE id = ${input.itemId} AND project_id = ${projectId} AND removed_at IS NULL
          AND (active_run IS NULL OR active_run = ${key}
            OR updated_at < now() - interval '1 hour'
            OR active_run IN (
              SELECT r.id FROM "seo-writer".runs AS r
              JOIN workflow.workflow_runs AS run ON run.id = r.run_id
              WHERE run.status IN ('completed', 'failed', 'cancelled')
            )) RETURNING id
      `;
        if (!claimed)
          throw new FatalError(
            "Queue item is missing or already has a Run in progress",
          );
      }
      const item = input.itemId
        ? await readItem(sql, projectId, input.itemId)
        : null;
      if (input.refresh && !item?.searchConsole?.page)
        throw new FatalError("No ranking page is saved for this keyword");
      const values =
        input.attempt && kind !== "push"
          ? await claimSetupRun(
              sql,
              kind,
              input.attempt,
              projectId,
              input.itemId ?? null,
              runId,
            )
          : null;
      const voice = values
        ? setupVoice(values)
        : (profile?.voice ?? settings.voice);
      await sql`
      INSERT INTO "seo-writer".runs (id, run_id, project_id, item_id, kind, status)
      VALUES (${key}, ${runId}, ${projectId}, ${item?.id ?? null}, ${kind}, 'running') ON CONFLICT (id) DO NOTHING
    `;
      return {
        key,
        runId,
        project,
        item,
        refreshUrl:
          (input.refresh && item?.searchConsole?.page) || undefined,
        voice,
        priorBrief: item ? await latestBrief(sql, item.id) : null,
        priorDraft: item ? await latestDraft(sql, item.id) : null,
        cms: profile?.cms ?? settings.cms,
        cmsConnection: profile?.cms
          ? profile.cmsConnection
          : (settings.cmsConnection ?? null),
      };
    },
  );
}

export type Started = Awaited<ReturnType<typeof beginWork>>;

export async function failWork(run: Started, message: string, budget = false) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const [finished] = await sql<{ itemId: string | null; kind: string }>`
      UPDATE "seo-writer".runs SET status = ${budget ? "budget" : "failed"}, error = ${message}, finished_at = now()
      WHERE id = ${run.key} AND status = 'running' RETURNING item_id AS "itemId", kind
    `;
    if (finished?.itemId) {
      await sql`
        UPDATE "seo-writer".queue SET status = CASE WHEN ${budget || finished.kind === "push"}::boolean THEN status ELSE 'failed' END,
          last_error = ${message}, active_run = NULL, updated_at = now()
        WHERE id = ${finished.itemId} AND active_run = ${run.key}
      `;
    }
  });
}

export async function completeWork(
  { sql }: Pick<StepContext, "sql">,
  run: Started,
  status: "briefed" | "drafted" | "pushed" | null,
  setupValues?: Partial<SetupState["values"]>,
) {
  const [finished] = await sql<{ status: string }>`
    SELECT status FROM "seo-writer".runs WHERE id = ${run.key} FOR UPDATE
  `;
  if (finished?.status === "completed") return;
  if (finished?.status !== "running")
    throw new FatalError("This Run is no longer active");
  if (run.item && status) {
    const updated = await sql`
      UPDATE "seo-writer".queue SET status = ${status}, last_error = NULL, active_run = NULL, updated_at = now()
      WHERE id = ${run.item.id} AND active_run = ${run.key} RETURNING id
    `;
    if (!updated.length)
      throw new FatalError("Queue item is no longer assigned to this Run");
  }
  await sql`UPDATE "seo-writer".runs SET status = 'completed', finished_at = now() WHERE id = ${run.key}`;
  if (setupValues) await saveSetupResult(sql, run.runId, setupValues);
}

export async function dailySelection() {
  "use step";
  const runId = getWorkflowMetadata().workflowRunId;
  return withStepContext(
    async ({ settings, sql }: StepContext<WriterSettings>) => {
      const { projectId } = settings;
      const [profile] = await sql<{ dailyDrafts: number | null }>`
        SELECT (voice->>'dailyDrafts')::int AS "dailyDrafts" FROM "seo-writer".profiles WHERE project_id = ${projectId}
      `;
      const dailyDrafts = profile?.dailyDrafts ?? settings.dailyDrafts;
      if (dailyDrafts === 0) return null;
      const [project] = await sql<{ id: string }>`
      SELECT id FROM "seo-research".projects WHERE id = ${projectId} AND deleted_at IS NULL
    `;
      if (!project) return null;
      const day = new Date().toISOString().slice(0, 10);
      const [claim] = await sql`
      INSERT INTO "seo-writer".runs (id, run_id, project_id, kind, status, scheduled_day)
      VALUES (${runId}, ${runId}, ${projectId}, 'daily', 'running', ${day}::date) ON CONFLICT DO NOTHING RETURNING id
    `;
      if (!claim) {
        const [existing] =
          await sql`SELECT id FROM "seo-writer".runs WHERE id = ${runId} AND status = 'running'`;
        if (!existing) return null;
      }
      const items = await sql<{ itemId: string; needsBrief: boolean }>`
      SELECT q.id AS "itemId", q.status = 'queued' AS "needsBrief"
      FROM "seo-writer".queue q WHERE q.project_id = ${projectId} AND q.removed_at IS NULL
        AND (q.active_run IS NULL OR q.updated_at < now() - interval '1 hour'
          OR q.active_run IN (
            SELECT r.id FROM "seo-writer".runs AS r
            JOIN workflow.workflow_runs AS run ON run.id = r.run_id
            WHERE run.status IN ('completed', 'failed', 'cancelled')
          ))
        AND (q.status = 'queued' OR (q.status = 'briefed' AND EXISTS (
          SELECT 1 FROM "seo-writer".runs b JOIN "seo-writer".runs daily ON daily.run_id = b.run_id AND daily.kind = 'daily'
          WHERE b.id = (SELECT id FROM "seo-writer".briefs WHERE item_id = q.id ORDER BY created_at DESC, id DESC LIMIT 1)
        )))
      ORDER BY q.priority, q.created_at, q.id LIMIT ${dailyDrafts}::int
    `;
      return { runId, projectId, items };
    },
  );
}

export async function finishDaily(
  runId: string,
  exhausted: boolean,
  failed: boolean,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const status = exhausted ? "budget" : failed ? "failed" : "completed";
    await sql`UPDATE "seo-writer".runs SET status = ${status}, finished_at = now() WHERE id = ${runId}`;
  });
}
