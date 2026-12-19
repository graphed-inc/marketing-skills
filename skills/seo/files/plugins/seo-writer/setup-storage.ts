import type { AppSql, AppTools } from "@graphed/cloud-sdk";
import type { z } from "zod";
import type { WriterSettings } from "./inputs.js";
import {
  addQueue,
  latestBrief,
  latestDraft,
  readProfile,
} from "./queue-storage.js";
import { getProject } from "./sources.js";
import {
  initialSetup,
  setupSelection,
  setupState,
  setupTransition,
  setupVoice,
  type PaidSetupStep,
  type SetupState,
  type setupUpdate,
} from "./setup.js";

async function setupRow(sql: AppSql) {
  const [saved] = await sql<{
    state: string;
    revision: number;
    runId: string | null;
  }>`
    SELECT state::text, revision, run_id AS "runId" FROM "seo-writer".setup WHERE id = 'install'
  `;
  return saved
    ? { ...saved, state: setupState.parse(JSON.parse(saved.state)) }
    : null;
}

async function setupArticles(sql: AppSql, state: SetupState) {
  const { step, values } = state;
  if (!values.itemId || (step !== "brief" && step !== "draft" && step !== null))
    return { state, brief: null, draft: null };

  const draft = await latestDraft(
    sql,
    values.itemId,
    step === null ? values.draftId || undefined : undefined,
  );
  const brief = await latestBrief(
    sql,
    values.itemId,
    draft?.briefId ||
      (step !== "brief" ? values.briefId || undefined : undefined),
  );
  // Saved articles satisfy setup even when a different attempt generated them.
  if (step === null || !brief || (step === "draft" && !draft))
    return { state, brief, draft };
  return {
    state: {
      step: draft ? null : ("draft" as const),
      values: { ...values, briefId: brief.id, draftId: draft?.id ?? "" },
      pending: undefined,
    },
    brief,
    draft,
  };
}

async function latestSetupRun(
  sql: AppSql,
  state: SetupState,
  runId: string | null | undefined,
) {
  if (!state.pending || !runId) return;
  // Anchor the search to the claimed attempt, then consider newer work for
  // the same project, item and step. An earlier attempt cannot mask this one.
  const [run] = await sql<{
    runId: string;
    status: string;
    error: string | null;
    workflowStatus: string | null;
  }>`
    SELECT candidate.run_id AS "runId", candidate.status, candidate.error,
      workflow_run.status::text AS "workflowStatus"
    FROM "seo-writer".runs AS candidate
    LEFT JOIN workflow.workflow_runs AS workflow_run
      ON workflow_run.id = candidate.run_id
    JOIN "seo-writer".runs AS claimed
      ON candidate.project_id = claimed.project_id
      AND candidate.item_id IS NOT DISTINCT FROM claimed.item_id
      AND candidate.kind = claimed.kind
    WHERE claimed.run_id = ${runId} AND claimed.project_id = ${state.values.projectId}
      AND claimed.kind = ${state.step}
      AND claimed.item_id IS NOT DISTINCT FROM ${state.step === "voice" ? null : state.values.itemId}::text
      AND (candidate.started_at, candidate.id) >= (claimed.started_at, claimed.id)
    ORDER BY candidate.started_at DESC, candidate.id DESC LIMIT 1
  `;
  // A cancelled workflow skips its last step, so its saved row stays running.
  if (
    run?.status === "running" &&
    ["completed", "failed", "cancelled"].includes(run.workflowStatus ?? "")
  )
    return {
      ...run,
      status: "failed",
      error: "The setup run ended before it finished.",
    };
  return run;
}

export async function readSetup(sql: AppSql, settings: WriterSettings) {
  const saved = await setupRow(sql);
  const stored = saved?.state ?? initialSetup(settings);
  const run = await latestSetupRun(sql, stored, saved?.runId);
  const { state, brief, draft } = await setupArticles(sql, stored);
  const { pending: storedPending, ...rest } = state;
  const relevant = storedPending ? run : undefined;
  const failed = relevant?.status === "failed" || relevant?.status === "budget";
  const superseded = relevant && relevant.runId !== saved?.runId;
  const pending = failed || superseded ? undefined : storedPending;
  return {
    ...rest,
    ...(pending === undefined ? {} : { pending }),
    revision: saved?.revision ?? 0,
    runId: relevant?.runId ?? (storedPending ? (saved?.runId ?? null) : null),
    runFailure: failed ? relevant.error || "The setup run failed." : null,
    externalRunInProgress: Boolean(superseded && relevant.status === "running"),
    summary:
      state.step === null && draft && brief
        ? {
            outline: brief.result.outline,
            title: draft.result.title,
            wordCount: draft.result.wordCount,
            internalLinks: draft.result.placedLinks.length,
          }
        : null,
  };
}

async function persistSetup(sql: AppSql, revision: number, state: SetupState) {
  await sql`
    INSERT INTO "seo-writer".setup (id, revision, state) VALUES ('install', ${revision + 1}::int, ${JSON.stringify(state)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET revision = excluded.revision, state = excluded.state, run_id = NULL
  `;
}

export async function saveSetup(
  sql: AppSql,
  settings: WriterSettings,
  input: z.output<typeof setupUpdate>,
  warehouse?: Pick<AppTools["warehouse"], "query">,
) {
  await sql`SELECT pg_advisory_xact_lock(hashtext('seo-writer:setup'))`;
  const saved = await setupRow(sql);
  if (input.revision !== (saved?.revision ?? 0))
    throw new Error("Setup changed in another tab. Reload to resume.");
  const stored = saved?.state ?? initialSetup(settings);
  const { revision, ...requested } = input;
  const run =
    requested.pending !== stored.pending
      ? await latestSetupRun(sql, stored, saved?.runId)
      : undefined;
  const { state: resolved } = await setupArticles(sql, stored);
  if (resolved.step !== stored.step) {
    if (requested.pending && requested.step !== resolved.step)
      throw new Error(
        "Saved article work is available. Reload setup to continue.",
      );
    if (
      resolved.step === null ||
      requested.step === stored.step ||
      (requested.step === resolved.step && !requested.pending)
    ) {
      await persistSetup(sql, revision, resolved);
      return readSetup(sql, settings);
    }
  }
  if (
    run?.status === "running" &&
    run.runId !== saved?.runId &&
    requested.pending
  )
    throw new Error("Wait for the current Run to finish");
  // A finished Run has consumed its attempt, so the next one may start.
  const current =
    run && run.status !== "running"
      ? { ...resolved, pending: undefined }
      : resolved;
  let next = setupTransition(current, requested);
  const advancing = current.step !== next.step;
  if (current.pending && current.pending === next.pending)
    return readSetup(sql, settings);
  if (
    current.pending &&
    saved?.runId &&
    run?.runId === saved.runId &&
    run.status === "running"
  ) {
    if (advancing) throw new Error("Wait for the current Run to finish");
    if (!next.pending) {
      await sql`
        WITH retired AS (
          UPDATE "seo-writer".runs
          SET status = 'failed', error = 'Setup attempt ended', finished_at = now()
          WHERE run_id = ${saved.runId} AND project_id = ${current.values.projectId}
            AND status = 'running'
          RETURNING id, item_id
        )
        UPDATE "seo-writer".queue q SET active_run = NULL, updated_at = now()
        FROM retired WHERE q.id = retired.item_id AND q.active_run = retired.id
      `;
    }
  }
  const { projectId } = next.values;
  if (advancing || next.pending) await getProject(sql, projectId);
  if (current.step === "project" && advancing) {
    const profile = await readProfile(sql, projectId);
    if (profile)
      next.values = {
        ...next.values,
        ...profile.voice,
        sitemapUrl: profile.voice.sitemapUrl ?? "",
        cms: profile.cms ?? next.values.cms,
        cmsConnection: profile.cms
          ? (profile.cmsConnection ?? "")
          : next.values.cmsConnection,
      };
  }
  if (current.step === "cms" && advancing) {
    await sql`
      INSERT INTO "seo-writer".profiles (project_id, voice, cms, cms_connection)
      VALUES (${projectId}, ${JSON.stringify(setupVoice(next.values))}::jsonb, ${next.values.cms}, ${next.values.cmsConnection || null})
      ON CONFLICT (project_id) DO UPDATE SET voice = jsonb_strip_nulls(jsonb_build_object('dailyDrafts', profiles.voice->'dailyDrafts') || excluded.voice), cms = excluded.cms,
        cms_connection = excluded.cms_connection, updated_at = now()
    `;
  }
  if (current.step === "keywords" && advancing) {
    const { items } = await addQueue(
      sql,
      projectId,
      setupSelection(next.values.selection),
      100,
      warehouse,
    );
    next.values.itemId = items[0]?.id ?? "";
    if (!next.values.itemId) throw new Error("Choose a keyword to brief");
    next = (await setupArticles(sql, next)).state;
  }
  await persistSetup(sql, revision, next);
  return readSetup(sql, settings);
}

export async function claimSetupRun(
  sql: AppSql,
  step: PaidSetupStep,
  attempt: string,
  projectId: string,
  itemId: string | null,
  runId: string,
) {
  await sql`SELECT pg_advisory_xact_lock(hashtext('seo-writer:setup'))`;
  const [row] = await sql<{ state: string }>`
    UPDATE "seo-writer".setup SET run_id = ${runId}
    WHERE id = 'install' AND state->>'step' = ${step} AND state->>'pending' = ${attempt}
      AND state->'values'->>'projectId' = ${projectId}
      AND (${itemId}::text IS NULL OR state->'values'->>'itemId' = ${itemId})
      AND (run_id IS NULL OR run_id = ${runId}) RETURNING state::text
  `;
  if (!row) throw new Error("Review and confirm this setup Run first");
  return setupState.parse(JSON.parse(row.state)).values;
}

export async function saveSetupResult(
  sql: AppSql,
  runId: string,
  values: Partial<SetupState["values"]>,
) {
  await sql`
    UPDATE "seo-writer".setup
    SET state = jsonb_set(state, '{values}', (state->'values') || ${JSON.stringify(values)}::jsonb)
    WHERE id = 'install' AND run_id = ${runId}
  `;
}
