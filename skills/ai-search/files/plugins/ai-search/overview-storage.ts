import type { AppSql } from "@graphed/cloud-sdk";
import type { z } from "zod";
import type { Engine, historyInput } from "./inputs.js";
import {
  countOverview,
  type OverviewAnswer,
  type OverviewCounts,
  type OverviewRollup,
  type OverviewSlice,
} from "./overview-rollups.js";

type History = z.output<typeof historyInput>;
type AnswerRow = {
  runId: string;
  engine: Engine;
  promptId: string;
  promptText: string;
  branded: boolean;
  capturedAt: string;
  data: string;
};

export async function lockOverview(sql: AppSql, projectId: string) {
  const [project] = await sql<{ ready: boolean }>`
    SELECT overview_ready AS ready FROM "ai-search".projects
    WHERE id = ${projectId} FOR NO KEY UPDATE
  `;
  return project;
}

function buildRunStats(rows: AnswerRow[]) {
  const last = rows.at(-1);
  const latest = rows.find(({ capturedAt }) => capturedAt === last?.capturedAt);
  const earliest = rows[0];
  if (!latest || !earliest) return null;
  const answers = rows.map(({ data, ...row }) => {
    const answer: Pick<OverviewAnswer, "ok" | "mentions" | "sources"> & {
      factFlags: number;
    } = JSON.parse(data);
    return { ...row, ...answer };
  });
  const byTime = new Map<string, OverviewAnswer[]>();
  // Keep exact answer-time slices for a run/engine that straddles the cutoff.
  for (const answer of answers) {
    const group = byTime.get(answer.capturedAt) ?? [];
    group.push(answer);
    byTime.set(answer.capturedAt, group);
  }
  const slices: OverviewSlice[] = [...byTime].map(([capturedAt, rows]) => ({
    capturedAt,
    counts: countOverview(rows),
  }));
  return {
    run_id: latest.runId,
    engine: latest.engine,
    first_captured_at: earliest.capturedAt,
    last_captured_at: latest.capturedAt,
    latest_prompt_id: latest.promptId,
    totals: countOverview(answers),
    slices,
  };
}

type RunStats = NonNullable<ReturnType<typeof buildRunStats>>;

async function storeRunStats(sql: AppSql, projectId: string, rows: RunStats[]) {
  if (!rows.length) return;
  await sql`
    INSERT INTO "ai-search".overview_run_stats (
      project_id, run_id, engine, first_captured_at, last_captured_at, latest_prompt_id, totals, slices
    )
    SELECT ${projectId}, run_id, engine, first_captured_at, last_captured_at, latest_prompt_id, totals, slices
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS stats(
      run_id text, engine text, first_captured_at timestamptz, last_captured_at timestamptz,
      latest_prompt_id text, totals jsonb, slices jsonb
    )
    ON CONFLICT (project_id, run_id, engine) DO UPDATE SET
      first_captured_at = excluded.first_captured_at, last_captured_at = excluded.last_captured_at,
      latest_prompt_id = excluded.latest_prompt_id, totals = excluded.totals, slices = excluded.slices
  `;
}

const answerBatchSize = 200;

// The caller holds the project lock inside the App transaction. Backfill and
// check steps can therefore replace the same rollup without losing an answer.
export async function refreshOverview(
  sql: AppSql,
  projectId: string,
  runId?: string,
  engine?: Engine,
) {
  // Clear recorded changes before reading the answers. A write that commits
  // in between keeps its own record for the next read.
  await sql`
    DELETE FROM "ai-search".overview_changes
    WHERE project_id = ${projectId}
      AND (${runId ?? null}::text IS NULL OR run_id = ${runId ?? null})
      AND (${engine ?? null}::text IS NULL OR engine = ${engine ?? null})
  `;
  await sql`
    DELETE FROM "ai-search".overview_run_stats AS stats
    WHERE project_id = ${projectId}
      AND (${runId ?? null}::text IS NULL OR run_id = ${runId ?? null})
      AND (${engine ?? null}::text IS NULL OR engine = ${engine ?? null})
      AND NOT EXISTS (
        SELECT 1 FROM "ai-search".answers
        WHERE answers.project_id = stats.project_id AND answers.run_id = stats.run_id
          AND answers.engine = stats.engine
      )
  `;
  let cursor: AnswerRow | undefined;
  let group: AnswerRow[] = [];
  // Batch both source reads and writes. Split only between run/engine
  // groups on write, since each stored row covers the whole group.
  while (true) {
    const rows: AnswerRow[] = await sql<AnswerRow>`
      SELECT run_id AS "runId", engine, prompt_id AS "promptId", prompt_text AS "promptText", branded,
        to_char(captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "capturedAt",
        jsonb_build_object(
          'ok', data->'ok', 'mentions', data->'mentions', 'sources', data->'sources',
          'factFlags', jsonb_array_length(data->'facts')
        )::text AS data
      FROM "ai-search".answers
      WHERE project_id = ${projectId}
        AND (${runId ?? null}::text IS NULL OR run_id = ${runId ?? null})
        AND (${engine ?? null}::text IS NULL OR engine = ${engine ?? null})
        AND (${cursor?.runId ?? null}::text IS NULL OR
          (run_id, engine, captured_at, prompt_id) >
          (${cursor?.runId ?? null}, ${cursor?.engine ?? null}, ${cursor?.capturedAt ?? null}::timestamptz, ${cursor?.promptId ?? null}))
      ORDER BY run_id, engine, captured_at, prompt_id
      LIMIT ${answerBatchSize}::int
    `;
    const batches: RunStats[] = [];
    const appendGroup = () => {
      const stats = buildRunStats(group);
      if (stats) batches.push(stats);
    };
    for (const row of rows) {
      if (
        group.length &&
        (row.runId !== group[0]?.runId || row.engine !== group[0]?.engine)
      ) {
        appendGroup();
        group = [];
      }
      group.push(row);
    }
    if (rows.length < answerBatchSize) appendGroup();
    await storeRunStats(sql, projectId, batches);
    if (rows.length < answerBatchSize) return;
    cursor = rows.at(-1);
  }
}

type StoredRow = {
  runId: string;
  engine: Engine;
  capturedAt: string;
  tieRank: number;
  counts: string;
};

function selectOverview(sql: AppSql, input: History, refreshed = false) {
  return sql<StoredRow | { runId: null }>`
    WITH bounds AS (SELECT now() - make_interval(days => ${input.days}::int) AS cutoff)
    SELECT stats.run_id AS "runId", stats.engine,
      to_char(stats.last_captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "capturedAt",
      dense_rank() OVER (ORDER BY stats.run_id DESC, stats.engine)::int AS "tieRank",
      CASE WHEN stats.run_id IS NULL THEN NULL
        WHEN ${input.runId ?? null}::text IS NOT NULL OR stats.first_captured_at >= bounds.cutoff
          THEN jsonb_build_array(stats.totals)::text
        ELSE (
          SELECT jsonb_agg(slice->'counts')::text
          FROM jsonb_array_elements(stats.slices) AS slice
          WHERE (slice->>'capturedAt')::timestamptz >= bounds.cutoff
        ) END AS counts
    FROM "ai-search".projects AS project
    CROSS JOIN bounds
    LEFT JOIN "ai-search".overview_run_stats AS stats ON stats.project_id = project.id
      AND (${input.engine ?? null}::text IS NULL OR stats.engine = ${input.engine ?? null})
      AND CASE WHEN ${input.runId ?? null}::text IS NULL
        THEN stats.last_captured_at >= bounds.cutoff ELSE stats.run_id = ${input.runId ?? null} END
      AND stats.run_id NOT IN (
        SELECT old.run_id FROM "ai-search".checks AS old
        WHERE old.project_id = project.id AND old.started_at < (project.config->>'historyFrom')::timestamptz
      )
    WHERE project.id = ${input.projectId} AND project.overview_ready
      AND (${refreshed}::boolean OR NOT EXISTS (
        SELECT 1 FROM "ai-search".overview_changes AS changes WHERE changes.project_id = project.id
      ))
    ORDER BY stats.last_captured_at DESC, stats.run_id DESC, stats.latest_prompt_id, stats.engine
  `;
}

export async function readOverview(
  sql: AppSql,
  input: History,
): Promise<OverviewRollup[]> {
  let rows = await selectOverview(sql, input);
  if (!rows.length) {
    const project = await lockOverview(sql, input.projectId);
    // A default project can be displayed before it is saved. It has no answers.
    if (!project) return [];
    if (project.ready) {
      const changed = await sql<{ runId: string }>`
        SELECT DISTINCT run_id AS "runId" FROM "ai-search".overview_changes
        WHERE project_id = ${input.projectId} ORDER BY run_id
      `;
      for (const { runId } of changed)
        await refreshOverview(sql, input.projectId, runId);
    } else {
      await refreshOverview(sql, input.projectId);
      await sql`UPDATE "ai-search".projects SET overview_ready = true WHERE id = ${input.projectId}`;
    }
    rows = await selectOverview(sql, input, true);
  }
  return rows.flatMap((row) => {
    if (row.runId === null) return [];
    const { counts, ...metadata } = row;
    const pieces: OverviewCounts[] = JSON.parse(counts);
    return pieces.map((counts) => ({ ...metadata, counts }));
  });
}
