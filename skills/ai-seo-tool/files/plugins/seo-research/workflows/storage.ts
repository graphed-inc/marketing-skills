import {
  withStepContext,
  type AppSql,
  type WarehouseRow,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import { getWorkflowMetadata } from "workflow";
import type { Market } from "../inputs.js";
import { countsSaved } from "../keyword-count-observations.js";
import { number, record, string } from "../tool-results.js";

export async function writeReport(
  sql: AppSql,
  kind: string,
  input: WarehouseRow & { domain: string; projectId: string },
  result: WarehouseValue,
) {
  const { workflowRunId } = getWorkflowMetadata();
  const count =
    kind === "site-overview" ? number(record(result).rankedKeywordCount) : null;
  const location = number(input.location);
  const language = string(input.language);
  const counted = count !== null && location !== null && language !== null;
  if (counted) await countsSaved(sql);
  await sql`
    WITH report AS (
      INSERT INTO reports (run_id, project_id, kind, domain, input, result)
      SELECT ${workflowRunId}, id, ${kind}, ${input.domain}, ${JSON.stringify(input)}::jsonb, ${JSON.stringify(result)}::jsonb
      FROM projects WHERE id = ${input.projectId} AND deleted_at IS NULL
      ON CONFLICT (project_id, run_id, kind) DO NOTHING
      RETURNING domain, completed_at
    )
    INSERT INTO keyword_count_observations AS saved
      (domain, location, language, source, filters, input_hash, count, recency)
    SELECT domain, ${location}::int, ${language}, 'site-overview', 'null'::jsonb, '',
      ${count}::double precision, completed_at
    FROM report WHERE ${counted}
    ON CONFLICT (domain, location, language, source, filters, input_hash)
    DO UPDATE SET count = excluded.count, recency = excluded.recency
    WHERE saved.recency < excluded.recency
  `;
}

export async function saveReport<Result extends WarehouseValue>(
  kind: string,
  input: WarehouseRow & { domain: string; projectId: string },
  result: Result,
): Promise<Result> {
  "use step";
  await withStepContext(({ sql }) => writeReport(sql, kind, input, result));
  return result;
}

export type Rank = {
  keyword: string;
  position: number | null;
  url: string | null;
  depth: number;
  competitors: Record<string, number | null>;
  serp: { url: string; domain: string; position: number }[];
};

export async function saveRanks<
  Result extends WarehouseRow & { day: string; ranks: Rank[] },
>(
  input: WarehouseRow & Market & { domain: string; projectId: string },
  result: Result,
): Promise<Result> {
  "use step";
  await withStepContext(async ({ sql }) => {
    const { domain, location, language } = input;
    if (result.ranks.length) {
      await sql`
        WITH positions AS (
          SELECT * FROM jsonb_to_recordset(${JSON.stringify(result.ranks)}::jsonb)
            AS rank(keyword text, position int, url text, depth int, competitors jsonb, serp jsonb)
        )
        INSERT INTO daily_positions (tracked_id, day, position, url, depth, competitors, serp)
        SELECT tracked.id, ${result.day}::date, positions.position, positions.url, positions.depth, positions.competitors, positions.serp
        FROM positions JOIN tracked_keywords tracked USING (keyword)
        WHERE tracked.project_id = ${input.projectId} AND tracked.domain = ${domain}
          AND tracked.location = ${location}::int AND tracked.language = ${language}
        ON CONFLICT (tracked_id, day) DO UPDATE
        SET position = excluded.position, url = excluded.url, depth = excluded.depth, competitors = excluded.competitors, serp = excluded.serp
      `;
    }
    await writeReport(sql, "check-ranks", input, result);
  });
  return result;
}
