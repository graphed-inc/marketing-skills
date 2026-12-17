import type { AppSql } from "@graphed/cloud-sdk";
import type { z } from "zod";
import type { Engine, historyInput } from "./inputs.js";
import type { AnswerData, CheckSummary } from "./tables.js";

type History = z.output<typeof historyInput>;
type AnswerRow = {
  projectId: string;
  runId: string;
  engine: Engine;
  promptId: string;
  branded: boolean;
  capturedAt: string;
  promptText: string;
  data: string;
};
export function decodeAnswer({ data, capturedAt, ...row }: AnswerRow) {
  const value: AnswerData = JSON.parse(data);
  return { ...row, ...value, capturedAt: new Date(capturedAt).toISOString() };
}

export async function readSamples(sql: AppSql, input: History) {
  const rows = await sql<AnswerRow>`
    SELECT project_id AS "projectId", run_id AS "runId", engine, prompt_id AS "promptId", branded,
      captured_at::text AS "capturedAt", prompt_text AS "promptText", (data - 'text')::text AS data
    FROM "ai-search".answers
    WHERE project_id = ${input.projectId} AND (${input.engine ?? null}::text IS NULL OR engine = ${input.engine ?? null})
      AND CASE WHEN ${input.runId ?? null}::text IS NULL
        THEN captured_at >= now() - make_interval(days => ${input.days}::int)
        ELSE run_id = ${input.runId ?? null} END
      AND run_id NOT IN (
        SELECT old.run_id FROM "ai-search".checks AS old JOIN "ai-search".projects AS p ON p.id = old.project_id
        WHERE old.project_id = ${input.projectId} AND old.started_at < (p.config->>'historyFrom')::timestamptz
      )
    ORDER BY captured_at DESC, run_id DESC, prompt_id, engine
  `;
  return rows.map(({ data, capturedAt, ...row }) => {
    const value: Omit<AnswerData, "text"> = JSON.parse(data);
    return { ...row, ...value, capturedAt: new Date(capturedAt).toISOString() };
  });
}

export async function promptAnswers(
  sql: AppSql,
  input: History & { promptId: string; limit: number; offset: number },
) {
  const rows = await sql<AnswerRow>`
    SELECT project_id AS "projectId", run_id AS "runId", engine, prompt_id AS "promptId", branded,
      captured_at::text AS "capturedAt", prompt_text AS "promptText", data::text
    FROM "ai-search".answers
    WHERE project_id = ${input.projectId} AND prompt_id = ${input.promptId}
      AND (${input.engine ?? null}::text IS NULL OR engine = ${input.engine ?? null})
      AND CASE WHEN ${input.runId ?? null}::text IS NULL
        THEN captured_at >= now() - make_interval(days => ${input.days}::int)
        ELSE run_id = ${input.runId ?? null} END
      AND run_id NOT IN (
        SELECT old.run_id FROM "ai-search".checks AS old JOIN "ai-search".projects AS p ON p.id = old.project_id
        WHERE old.project_id = ${input.projectId} AND old.started_at < (p.config->>'historyFrom')::timestamptz
      )
    ORDER BY captured_at DESC, run_id DESC, engine LIMIT ${input.limit}::int OFFSET ${input.offset}::int
  `;
  return rows.map(decodeAnswer);
}

type CheckRow = {
  projectId: string;
  runId: string;
  startedAt: string;
  completedAt: string | null;
  total: number;
  summary: string | null;
};
function decodeCheck(row: CheckRow) {
  const summary: CheckSummary | null = row.summary
    ? JSON.parse(row.summary)
    : null;
  return {
    ...row,
    status: row.completedAt ? ("completed" as const) : ("running" as const),
    summary,
    startedAt: new Date(row.startedAt).toISOString(),
    completedAt: row.completedAt
      ? new Date(row.completedAt).toISOString()
      : null,
  };
}

export async function recentChecks(
  sql: AppSql,
  input: {
    projectId: string;
    limit: number;
    offset: number;
    finishedFirst?: boolean;
  },
) {
  const rows = await sql<CheckRow>`
    SELECT project_id AS "projectId", run_id AS "runId", started_at::text AS "startedAt",
      completed_at::text AS "completedAt", total, summary::text
    FROM "ai-search".checks WHERE project_id = ${input.projectId}
      AND run_id NOT IN (
        SELECT old.run_id FROM "ai-search".checks AS old JOIN "ai-search".projects AS p ON p.id = old.project_id
        WHERE old.project_id = ${input.projectId} AND old.started_at < (p.config->>'historyFrom')::timestamptz
      )
    ORDER BY (${input.finishedFirst ?? false}::boolean AND completed_at IS NULL),
      started_at DESC, run_id DESC LIMIT ${input.limit}::int OFFSET ${input.offset}::int
  `;
  return rows.map(decodeCheck);
}

export async function checkStatus(
  sql: AppSql,
  projectId: string,
  runId: string,
) {
  const [row] = await sql<CheckRow & { attempted: number; answered: number }>`
    SELECT c.project_id AS "projectId", c.run_id AS "runId", c.started_at::text AS "startedAt",
      c.completed_at::text AS "completedAt", c.total, c.summary::text,
      count(a.engine)::int AS attempted, count(*) FILTER (WHERE a.data->>'ok' = 'true')::int AS answered
    FROM "ai-search".checks AS c LEFT JOIN "ai-search".answers AS a USING (project_id, run_id)
    WHERE c.project_id = ${projectId} AND c.run_id = ${runId}
    GROUP BY c.project_id, c.run_id
  `;
  if (!row) return null;
  const check = decodeCheck(row);
  return {
    ...check,
    attempted: check.summary?.attempted ?? row.attempted,
    answered: check.summary?.answered ?? row.answered,
  };
}
