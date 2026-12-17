import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { overviewInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { configuredMarket } from "../market.js";
import { rankMover } from "../rankings.js";

type PositionRow = {
  keyword: string;
  day: string | null;
  position: number | null;
  url: string | null;
  depth: number | null;
  competitors: string | null;
  serp: string | null;
};
type DailyPosition = Omit<
  PositionRow,
  "keyword" | "day" | "competitors" | "serp"
> & {
  day: string;
  serp: z.output<typeof serpRows>;
  competitors: Record<string, number | null>;
};
const serpRows = z.array(
  z.object({ url: z.string(), domain: z.string(), position: z.number() }),
);
const competitorPositions = z.record(z.string(), z.number().nullable());

export const rankingsInput = overviewInput
  .extend({
    historyDays: z.number().int().min(2).max(180).default(90),
    compareDays: z.number().int().min(1).max(90).default(7),
  })
  .refine(
    (input) => input.historyDays > input.compareDays,
    "History must include the comparison day",
  );

export async function readRankHistories(
  input: z.output<typeof overviewInput> & {
    historyDays: number;
    keyword?: string;
  },
  ctx: Pick<SeoContext, "sql" | "settings">,
) {
  const project = await getProject(ctx.sql, ctx.settings, input.projectId);
  const { domain } = project;
  const { location, language } = configuredMarket(input, project);
  const rows = await ctx.sql<PositionRow>`
    SELECT t.keyword, p.day::text AS day, p.position, p.url, p.depth, p.competitors::text, p.serp::text
    FROM "seo-research".tracked_keywords AS t
    LEFT JOIN "seo-research".daily_positions AS p ON p.tracked_id = t.id
      AND p.day >= (now() AT TIME ZONE 'UTC')::date - ${input.historyDays - 1}::int
    WHERE t.project_id = ${input.projectId} AND t.domain = ${domain}
      AND t.location = ${location}::int
      AND t.language = ${language}
      AND (${input.keyword ?? null}::text IS NULL OR t.keyword = ${input.keyword ?? null})
    ORDER BY t.keyword, p.day
  `;
  const byKeyword = new Map<string, DailyPosition[]>();
  for (const { keyword, day, competitors, serp, ...rest } of rows) {
    const history = byKeyword.get(keyword) ?? [];
    if (day !== null) {
      history.push({
        day,
        serp: serpRows.parse(JSON.parse(serp ?? "[]")),
        ...rest,
        competitors: competitorPositions.parse(JSON.parse(competitors ?? "{}")),
      });
    }
    byKeyword.set(keyword, history);
  }
  return byKeyword;
}

export async function readRankings(
  input: z.output<typeof rankingsInput>,
  ctx: Pick<SeoContext, "sql" | "settings">,
) {
  const byKeyword = await readRankHistories(input, ctx);
  return [...byKeyword].map(([keyword, history]) => ({
    keyword,
    history,
    ...rankMover(history, input.compareDays),
  }));
}

export default query({ input: rankingsInput }, readRankings);
