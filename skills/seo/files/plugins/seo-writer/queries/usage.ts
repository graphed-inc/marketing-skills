import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { id, projectInput, type WriterContext } from "../inputs.js";
import { microsPerCredit } from "../budget.js";

type UsageRow = {
  series: string;
  label: string;
  calls: number;
  pricedCalls: number;
  reservedCalls: number;
  billedMicros: string | null;
  llmCalls: number;
  estimatedCalls: number;
};

export default query(
  {
    input: projectInput.extend({
      days: z.number().int().min(1).max(365).default(30),
      runId: id.optional(),
    }),
  },
  async (input, ctx: WriterContext) => {
    const rows = await ctx.sql<UsageRow>`
    WITH scoped AS (
      SELECT tool, run_id, status, billed_micros, estimated, tool LIKE 'llm:%' AS is_llm,
        to_char(called_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
      FROM "seo-writer".tool_calls
      WHERE project_id = ${input.projectId ?? ctx.settings.projectId}
        AND CASE WHEN ${input.runId ?? null}::text IS NULL
          THEN called_at >= now() - make_interval(days => ${input.days}::int)
          ELSE run_id = ${input.runId ?? null} END
    ), labels AS (
      SELECT 'tool' AS series, tool AS label, status, billed_micros, estimated, is_llm FROM scoped
      UNION ALL SELECT 'run', run_id, status, billed_micros, estimated, is_llm FROM scoped
      UNION ALL SELECT 'day', day, status, billed_micros, estimated, is_llm FROM scoped
    )
    SELECT series, label, count(*) FILTER (WHERE status <> 'reserved')::int AS calls,
      count(billed_micros)::int AS "pricedCalls",
      count(*) FILTER (WHERE status = 'reserved')::int AS "reservedCalls",
      sum(billed_micros)::text AS "billedMicros",
      count(*) FILTER (WHERE is_llm AND status <> 'reserved')::int AS "llmCalls",
      count(*) FILTER (WHERE estimated)::int AS "estimatedCalls"
    FROM labels GROUP BY series, label ORDER BY series, label
  `;
    const series = (name: string) =>
      rows
        .filter(({ series }) => series === name)
        .map(
          ({
            label,
            calls,
            pricedCalls,
            reservedCalls,
            billedMicros,
            llmCalls,
            estimatedCalls,
          }) => ({
            label,
            calls,
            pricedCalls,
            reservedCalls,
            billedMicros: billedMicros === null ? null : Number(billedMicros),
            llmCalls,
            estimatedCalls,
            billedCredits:
              billedMicros === null
                ? null
                : Number(billedMicros) / microsPerCredit,
          }),
        );
    const tools = series("tool").map(({ label, ...row }) => ({
      ...row,
      tool: label,
    }));
    const knownBilledMicros = tools.reduce(
      (total, { billedMicros }) => total + (billedMicros ?? 0),
      0,
    );
    return {
      tools,
      daily: series("day").map(({ label, ...row }) => ({ ...row, day: label })),
      runs: series("run").map(({ label, ...row }) => ({
        ...row,
        runId: label,
      })),
      unpricedCalls: tools.reduce(
        (total, row) => total + row.calls - row.pricedCalls,
        0,
      ),
      knownBilledMicros,
      knownBilledCredits: knownBilledMicros / microsPerCredit,
      llmCalls: tools.reduce((total, row) => total + row.llmCalls, 0),
    };
  },
);
