import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { projectScope, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";

const microsPerCredit = 10_000;

type UsageRow = {
  label: string;
  calls: number;
  pricedCalls: number;
  estimatedCalls: number;
  billedMicros: string | null;
};

export default query(
  {
    input: z.strictObject({
      ...projectScope,
      days: z.number().int().min(1).max(365).default(30),
      runId: z.string().trim().min(1).max(200).optional(),
    }),
  },
  async (input, ctx: SeoContext) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    const [rows, windows, cached] = await Promise.all([
      ctx.sql<UsageRow & { series: string }>`
      WITH calls AS (
        SELECT tool, run_id, billed_micros, estimated, to_char(called_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
        FROM "seo-research".tool_calls WHERE project_id = ${input.projectId}
        AND CASE WHEN ${input.runId ?? null}::text IS NULL
          THEN called_at >= now() - make_interval(days => ${input.days}::int)
          ELSE run_id = ${input.runId ?? null} END
      )
      SELECT 'tool' AS series, tool AS label, count(*)::int AS calls,
        count(billed_micros)::int AS "pricedCalls", sum(billed_micros)::text AS "billedMicros",
        count(*) FILTER (WHERE estimated)::int AS "estimatedCalls"
      FROM calls GROUP BY tool
      UNION ALL
      SELECT 'day', day, count(*)::int, count(billed_micros)::int, sum(billed_micros)::text,
        count(*) FILTER (WHERE estimated)::int
      FROM calls GROUP BY day
      UNION ALL
      SELECT 'run', run_id, count(*)::int, count(billed_micros)::int, sum(billed_micros)::text,
        count(*) FILTER (WHERE estimated)::int
      FROM calls GROUP BY run_id
      ORDER BY series, label
    `,
      ctx.sql<{ d1: string; d7: string; d30: string; all: string }>`
      SELECT coalesce(sum(billed_micros) FILTER (WHERE called_at >= now() - interval '1 day'), 0)::text AS d1,
        coalesce(sum(billed_micros) FILTER (WHERE called_at >= now() - interval '7 days'), 0)::text AS d7,
        coalesce(sum(billed_micros) FILTER (WHERE called_at >= now() - interval '30 days'), 0)::text AS d30,
        coalesce(sum(billed_micros), 0)::text AS "all"
      FROM "seo-research".tool_calls WHERE project_id = ${input.projectId}
    `,
      ctx.sql<{ priced: number }>`
      SELECT count(*)::int AS priced FROM "seo-research".tool_calls
      WHERE project_id = ${input.projectId} AND billed_micros IS NOT NULL
    `,
    ]);
    const tools = rows
      .filter(({ series }) => series === "tool")
      .map(({ label, calls, pricedCalls, billedMicros, estimatedCalls }) => ({
        tool: label,
        calls,
        pricedCalls,
        estimatedCalls,
        billedMicros: billedMicros === null ? null : Number(billedMicros),
      }));
    const daily = rows
      .filter(({ series }) => series === "day")
      .map(({ label, calls, billedMicros, estimatedCalls }) => ({
        day: label,
        calls,
        estimatedCalls,
        billedMicros: billedMicros === null ? null : Number(billedMicros),
      }));
    const totals = windows[0];
    const knownBilledMicros = tools.reduce(
      (total, row) => total + (row.billedMicros ?? 0),
      0,
    );
    return {
      tools,
      daily,
      runs: rows
        .filter(({ series }) => series === "run")
        .map(({ label, calls, billedMicros, estimatedCalls }) => ({
          runId: label,
          calls,
          estimatedCalls,
          billedMicros: billedMicros === null ? null : Number(billedMicros),
        })),
      knownBilledMicros,
      knownBilledCredits: knownBilledMicros / microsPerCredit,
      unpricedCalls: tools.reduce(
        (total, row) => total + row.calls - row.pricedCalls,
        0,
      ),
      pricedCallsAllTime: cached[0]?.priced ?? 0,
      windows: {
        d1: Number(totals?.d1 ?? 0),
        d7: Number(totals?.d7 ?? 0),
        d30: Number(totals?.d30 ?? 0),
        all: Number(totals?.all ?? 0),
      },
    };
  },
);
