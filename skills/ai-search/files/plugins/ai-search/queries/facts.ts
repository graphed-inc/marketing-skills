import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import {
  historyInput,
  pageInput,
  type AiSearchContext,
  type Engine,
} from "../inputs.js";
import { getProject } from "../projects.js";
import type { FactFlag } from "../analyze.js";

export default query(
  {
    input: historyInput.extend({
      ...pageInput,
      truth: z.string().max(500).optional(),
    }),
  },
  async (input, ctx: Pick<AiSearchContext, "sql" | "settings">) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    const rows = await ctx.sql<
      FactFlag & {
        runId: string;
        promptId: string;
        promptText: string;
        engine: Engine;
        capturedAt: string;
      }
    >`
    SELECT run_id AS "runId", prompt_id AS "promptId", prompt_text AS "promptText", engine,
      captured_at::text AS "capturedAt", flag->>'claim' AS claim, flag->>'truth' AS truth,
      flag->>'severity' AS severity, flag->>'excerpt' AS excerpt
    FROM "ai-search".answers
    CROSS JOIN LATERAL jsonb_array_elements(data->'facts') WITH ORDINALITY AS flags(flag, flag_number)
    WHERE project_id = ${input.projectId} AND (${input.engine ?? null}::text IS NULL OR engine = ${input.engine ?? null})
      AND (${input.truth ?? null}::text IS NULL OR flag->>'truth' = ${input.truth ?? null})
      AND CASE WHEN ${input.runId ?? null}::text IS NULL
        THEN captured_at >= now() - make_interval(days => ${input.days}::int)
        ELSE run_id = ${input.runId ?? null} END
      AND run_id NOT IN (
        SELECT old.run_id FROM "ai-search".checks AS old JOIN "ai-search".projects AS p ON p.id = old.project_id
        WHERE old.project_id = ${input.projectId} AND old.started_at < (p.config->>'historyFrom')::timestamptz
      )
    ORDER BY captured_at DESC, run_id DESC, prompt_id, engine, flag_number
    LIMIT ${input.limit}::int OFFSET ${input.offset}::int
  `;
    return rows.map(({ capturedAt, ...row }) => ({
      ...row,
      capturedAt: new Date(capturedAt).toISOString(),
    }));
  },
);
