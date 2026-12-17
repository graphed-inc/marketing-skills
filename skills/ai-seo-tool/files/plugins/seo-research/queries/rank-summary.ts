import { query } from "@graphed/cloud-sdk";
import type { z } from "zod";
import type { SeoContext } from "../inputs.js";
import { configuredMarket } from "../market.js";
import { getProject } from "../projects.js";
import { rankChange } from "../rankings.js";
import { rankingsInput } from "./rankings.js";

type SummaryRow = {
  keyword: string;
  day: string | null;
  position: number | null;
  url: string | null;
  previous_day: string | null;
  previous_position: number | null;
};

export async function readRankSummary(
  input: z.output<typeof rankingsInput>,
  ctx: Pick<SeoContext, "sql" | "settings">,
) {
  const project = await getProject(ctx.sql, ctx.settings, input.projectId);
  const { location, language } = configuredMarket(input, project);
  const rows = await ctx.sql<SummaryRow>`
    SELECT t.keyword, latest.day::text AS day, latest.position, latest.url,
      previous.day::text AS previous_day, previous.position AS previous_position
    FROM "seo-research".tracked_keywords AS t
    LEFT JOIN LATERAL (
      SELECT p.day, p.position, p.url
      FROM "seo-research".daily_positions AS p
      WHERE p.tracked_id = t.id
        AND p.day >= (now() AT TIME ZONE 'UTC')::date - ${input.historyDays - 1}::int
      ORDER BY p.day DESC
      LIMIT 1
    ) AS latest ON true
    LEFT JOIN LATERAL (
      SELECT p.day, p.position
      FROM "seo-research".daily_positions AS p
      WHERE p.tracked_id = t.id
        AND p.day >= (now() AT TIME ZONE 'UTC')::date - ${input.historyDays - 1}::int
        AND p.day <= latest.day - ${input.compareDays}::int
      ORDER BY p.day DESC
      LIMIT 1
    ) AS previous ON true
    WHERE t.project_id = ${input.projectId} AND t.domain = ${project.domain}
      AND t.location = ${location}::int AND t.language = ${language}
    ORDER BY t.keyword
  `;
  return rows.map(
    ({ keyword, day, position, url, previous_day, previous_position }) => ({
      keyword,
      position,
      url,
      ...rankChange(
        day === null ? null : { day, position },
        previous_day === null
          ? null
          : { day: previous_day, position: previous_position },
      ),
    }),
  );
}

export default query({ input: rankingsInput }, readRankSummary);
