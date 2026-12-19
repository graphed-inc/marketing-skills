import { projectSite } from "./search-site.js";
import type { AppSql } from "@graphed/cloud-sdk";
import { z } from "zod";
import { defaultProjectId, type AiSearchSettings } from "./inputs.js";
import { getProject, insertPrompts, updateProject } from "./projects.js";
import {
  initialSetup,
  setupProject,
  setupPrompts,
  setupState,
  setupTransition,
  type setupUpdate,
} from "./setup.js";

async function setupRow(sql: AppSql) {
  const [row] = await sql<{
    state: string;
    revision: number;
    runId: string | null;
  }>`
    SELECT state::text, revision, run_id AS "runId" FROM "ai-search".setup WHERE id = 'install'
  `;
  return row && { ...row, run: row.runId ? await runState(sql, row.runId) : null };
}

/** What the claimed run can still give setup: a result later ("running"), a
 *  result now ("completed"), or none, so a fresh attempt may start (null). */
async function runState(sql: AppSql, runId: string) {
  const [run] = await sql<{ status: string; recent: boolean }>`
    SELECT status::text, created_at > now() - interval '2 hours' AS recent
    FROM workflow.workflow_runs WHERE id = ${runId}
  `;
  if (run?.status === "completed") return "completed";
  const unfinished = run?.status === "pending" || run?.status === "running";
  // A run this old was lost; it must not lock setup forever.
  return unfinished && run.recent ? "running" : null;
}

const storedSetup = setupState.extend({
  consumedAttempt: z.string().optional(),
  result: z.json().optional(),
});

function unpackSetup({
  state: saved,
  runId,
  run,
}: NonNullable<Awaited<ReturnType<typeof setupRow>>>) {
  const { step, values, consumedAttempt, pending } = storedSetup.parse(
    JSON.parse(saved),
  );
  values.gscSite = projectSite(values.domain, values.gscSite) ?? "";
  const state = { step, values };
  if (!runId) return { state: { ...state, pending }, consumedAttempt };
  const claimed = consumedAttempt ?? pending;
  // Keep the attempt available while setup can still use the result.
  return {
    state: { ...state, pending: run ? claimed : undefined },
    consumedAttempt: claimed,
  };
}

export async function readSetup(sql: AppSql, settings: AiSearchSettings) {
  const saved = await setupRow(sql);
  if (saved)
    return {
      ...unpackSetup(saved).state,
      revision: saved.revision,
    };
  return {
    ...initialSetup(
      settings,
      await getProject(sql, settings, defaultProjectId),
    ),
    revision: 0,
  };
}

export async function saveSetup(
  sql: AppSql,
  settings: AiSearchSettings,
  input: z.output<typeof setupUpdate>,
) {
  const saved = await setupRow(sql);
  const stored = saved ? unpackSetup(saved) : undefined;
  const current =
    saved && stored
      ? { ...stored.state, revision: saved.revision }
      : await readSetup(sql, settings);
  const { revision, ...requested } = input;
  if (revision !== current.revision)
    throw new Error("Setup changed in another tab. Reload to resume.");
  if (requested.pending && requested.pending === stored?.consumedAttempt)
    throw new Error("This setup attempt was already used");
  if (saved?.run === "running" && requested.step === current.step)
    throw new Error("Wait for the current setup run to finish");
  const next = setupTransition(current, requested);
  next.values.gscSite = projectSite(next.values.domain, next.values.gscSite) ?? "";
  if (next.step === null) {
    const [completed] = await sql<{ runId: string }>`
      SELECT run_id AS "runId" FROM "ai-search".checks
      WHERE project_id = ${defaultProjectId} AND run_id = ${saved?.runId ?? null}
        AND completed_at IS NOT NULL AND (summary->>'answered')::int > 0
    `;
    if (!completed)
      throw new Error(
        "Confirm and run a first check with an answer before continuing",
      );
    next.values.checkRunId = completed.runId;
  }
  const updated = await sql`
    INSERT INTO "ai-search".setup (id, revision, state)
    VALUES ('install', ${revision + 1}::int, ${JSON.stringify(next)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET revision = excluded.revision, state = excluded.state, run_id = NULL
    WHERE "ai-search".setup.revision = ${revision}::int
      AND "ai-search".setup.run_id IS NOT DISTINCT FROM ${saved?.runId ?? null} RETURNING revision
  `;
  if (!updated.length)
    throw new Error("Setup changed in another tab. Reload to resume.");
  if (
    (current.step === "sources" && next.step === "prompts") ||
    (current.step === "prompt-review" && next.step === "check")
  )
    await updateProject(
      sql,
      settings,
      defaultProjectId,
      setupProject(next.values),
    );
  if (current.step === "prompt-review" && next.step === "check")
    await insertPrompts(sql, defaultProjectId, setupPrompts(next.values));
  return { ...next, revision: revision + 1 };
}

/** Keeps a run's result for members who follow it without its Call. */
export async function saveSetupResult(
  sql: AppSql,
  runId: string,
  result: object,
) {
  await sql`
    UPDATE "ai-search".setup SET state = state || jsonb_build_object('result', ${JSON.stringify(result)}::jsonb)
    WHERE id = 'install' AND run_id = ${runId}
  `;
}

export async function claimSetupRun(
  sql: AppSql,
  step: "brand-draft" | "prompts" | "keywords" | "check",
  attempt: string,
  runId: string,
) {
  const [claimed] = await sql<{ state: string }>`
    UPDATE "ai-search".setup
    SET run_id = ${runId},
        state = (state - 'pending') || jsonb_build_object('consumedAttempt', ${attempt}::text)
    WHERE id = 'install' AND state->>'step' = ${step}
      AND (
        (run_id IS NULL AND state->>'pending' = ${attempt})
        OR (run_id = ${runId} AND coalesce(state->>'consumedAttempt', state->>'pending') = ${attempt})
      )
    RETURNING state::text
  `;
  if (!claimed) throw new Error("Review and confirm this setup Run first");
  return storedSetup.parse(JSON.parse(claimed.state)).values;
}
