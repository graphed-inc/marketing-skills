import { query } from "@graphed/cloud-sdk";
import { availableEngines } from "../engines.js";
import {
  pageInput,
  projectInput,
  type AiSearchContext,
  type Prompt,
  type Engine,
} from "../inputs.js";
import { getProject } from "../projects.js";

export default query(
  { input: projectInput.extend(pageInput) },
  async (input, ctx: Pick<AiSearchContext, "sql" | "settings">) => {
    const project = await getProject(ctx.sql, ctx.settings, input.projectId);
    const list = await ctx.sql<Prompt>`
    SELECT id, text, topic, funnel, source, volume, active FROM "ai-search".prompts
    WHERE project_id = ${project.id} AND removed_at IS NULL
    ORDER BY text_key, id LIMIT ${input.limit}::int OFFSET ${input.offset}::int
  `;
    const latest = list.length
      ? await ctx.sql<{
          promptId: string;
          engine: Engine;
          runId: string;
          capturedAt: string;
          ok: boolean;
          position: number | null;
        }>`
    SELECT DISTINCT ON (prompt_id, engine) prompt_id AS "promptId", engine, run_id AS "runId",
      captured_at::text AS "capturedAt", data->>'ok' = 'true' AS ok,
      (SELECT (mention->>'position')::int FROM jsonb_array_elements(data->'mentions') AS item(mention)
        WHERE mention->>'key' = 'me' LIMIT 1) AS position
    FROM "ai-search".answers WHERE project_id = ${project.id}
      AND prompt_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(list.map(({ id }) => id))}::jsonb))
      AND run_id NOT IN (
        SELECT old.run_id FROM "ai-search".checks AS old JOIN "ai-search".projects AS p ON p.id = old.project_id
        WHERE old.project_id = ${project.id} AND old.started_at < (p.config->>'historyFrom')::timestamptz
      )
    ORDER BY prompt_id, engine, "ai-search".answers.captured_at DESC, run_id DESC
  `
      : [];
    const byPrompt = new Map(
      latest.map((item) => [`${item.promptId}:${item.engine}`, item]),
    );
    const engines = availableEngines(project.engines);
    return {
      engines,
      rows: list.map((prompt) => ({
        ...prompt,
        cells: engines.map((engine) => {
          const answer = byPrompt.get(`${prompt.id}:${engine}`);
          const position = answer?.position ?? null;
          return {
            engine,
            position,
            runId: answer?.runId ?? null,
            capturedAt: answer
              ? new Date(answer.capturedAt).toISOString()
              : null,
            status: !answer?.ok
              ? ("no-answer" as const)
              : position !== null
                ? ("named" as const)
                : ("not-named" as const),
          };
        }),
      })),
    };
  },
);
