import type { AppDatabase, AppSql, SqlRow } from "@graphed/cloud-sdk";
import { z } from "zod";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { platform, type Competitor, type Platform } from "./inputs.js";
import { ads, competitorChanges, competitorSummaries } from "./tables.js";

const weekMs = 7 * 86_400_000;
type PlatformTotals = {
  competitor: string;
  platform: Platform;
  ads: number;
  active: number;
  firstSeen: number[];
};
type Ranked = { competitor: string | null; label: string; count: number };
export type CompetitorProjection = {
  stats: PlatformTotals[];
  hooks: Ranked[];
  angles: Ranked[];
};

type Context = {
  db: AppDatabase;
  sql: (...args: Parameters<AppSql>) => Promise<SqlRow[]>;
};

const changesTo = (competitors: Competitor[]) =>
  inArray(
    competitorChanges.competitor,
    competitors.map(({ domain }) => domain),
  );

const competitorKey = (competitors: Competitor[]) =>
  JSON.stringify(competitors.map(({ domain }) => domain).sort());

// App handlers and steps run in a scoped transaction. Writers and lazy
// backfills take the same lock before reading or changing the source rows.
export async function lockCompetitorSummaries(db: AppDatabase) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtext('ad-spy.competitor_summaries'))`,
  );
}

export async function refreshCompetitorSummary(
  ctx: Context,
  competitors: Competitor[],
): Promise<CompetitorProjection> {
  if (!competitors.length) return { stats: [], hooks: [], angles: [] };
  const key = competitorKey(competitors);
  // Clear recorded changes before reading the ads. A write that commits in
  // between keeps its own record for the next read.
  const changed = await ctx.db
    .delete(competitorChanges)
    .where(changesTo(competitors))
    .returning({ competitor: competitorChanges.competitor });
  if (changed.length) {
    const names = JSON.stringify([
      ...new Set(changed.map(({ competitor }) => competitor)),
    ]);
    // Other saved sets that include these competitors are out of date too.
    await ctx.db.delete(competitorSummaries).where(
      and(
        ne(competitorSummaries.key, key),
        sql`exists (
          select 1 from jsonb_array_elements_text(${competitorSummaries.key}::jsonb) as saved(competitor)
          where saved.competitor in (select jsonb_array_elements_text(${names}::jsonb))
        )`,
      ),
    );
  }
  const week = new Date(Date.now() - weekMs).toISOString();
  const stats = await ctx.db
    .select({
      competitor: ads.competitor,
      platform: ads.platform,
      ads: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where ${ads.active})::int`,
      firstSeen: sql<number[]>`coalesce(
        jsonb_agg(floor(extract(epoch from ${ads.firstSeenAt}) * 1000)
          order by ${ads.firstSeenAt}) filter (where ${ads.firstSeenAt} >= ${week}::timestamptz),
        '[]'::jsonb
      )`.mapWith((value: number[] | string) =>
        typeof value === "string" ? timestamps.parse(JSON.parse(value)) : value,
      ),
    })
    .from(ads)
    .where(
      inArray(
        ads.competitor,
        competitors.map(({ domain }) => domain),
      ),
    )
    .groupBy(ads.competitor, ads.platform);
  const ranked = (field: "hook" | "angle") =>
    ctx.sql`
      WITH labels AS (
        SELECT competitor, CASE WHEN ${field}::text = 'hook' THEN hook ELSE angle END AS label
        FROM "ad-spy".ads
        WHERE competitor IN (SELECT jsonb_array_elements_text(${key}::jsonb))
      ), counts AS (
        SELECT competitor, label, count(*)::int AS count
        FROM labels WHERE label IS NOT NULL
        GROUP BY GROUPING SETS ((competitor, label), (label))
      ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY competitor ORDER BY count DESC, label) AS rank FROM counts
      )
      SELECT competitor, label, count FROM ranked WHERE rank <= 5 ORDER BY rank, label
    `;
  const hooks = ranking.parse(await ranked("hook"));
  const angles = ranking.parse(await ranked("angle"));
  const content = { stats, hooks, angles };
  await ctx.db
    .insert(competitorSummaries)
    .values({ key, content })
    .onConflictDoUpdate({ target: competitorSummaries.key, set: { content } });
  return content;
}

const timestamps = z.array(z.number());
const ranking = z.array(
  z.object({
    competitor: z.string().nullable(),
    label: z.string(),
    count: z.number(),
  }),
);

function countSince(sorted: number[], cutoff: number) {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((sorted[middle] ?? Infinity) < cutoff) low = middle + 1;
    else high = middle;
  }
  return sorted.length - low;
}

export async function readCompetitorSummary(
  ctx: Context,
  competitors: Competitor[],
) {
  if (!competitors.length)
    return { competitors: [], topHooks: [], topAngles: [] };
  const read = async () => {
    const [row] = await ctx.db
      .select({
        content: competitorSummaries.content,
        changed: sql<boolean>`exists (${ctx.db
          .select({ id: competitorChanges.id })
          .from(competitorChanges)
          .where(changesTo(competitors))})`,
      })
      .from(competitorSummaries)
      .where(eq(competitorSummaries.key, competitorKey(competitors)));
    return row?.changed ? undefined : row?.content;
  };
  let content = await read();
  if (!content) {
    await lockCompetitorSummaries(ctx.db);
    content =
      (await read()) ?? (await refreshCompetitorSummary(ctx, competitors));
  }

  const { stats, hooks, angles } = content;
  const since = Date.now() - weekMs;
  const labels = (ranking: Ranked[], domain: string | null) =>
    ranking
      .filter(({ competitor }) => competitor === domain)
      .map(({ label, count }) => ({ label, count }));
  return {
    competitors: competitors.map((competitor) => {
      const rows = stats.filter((row) => row.competitor === competitor.domain);
      return {
        ...competitor,
        platforms: Object.fromEntries(
          platform.options.map((source) => {
            const row = rows.find(({ platform }) => platform === source);
            return [source, { ads: row?.ads ?? 0, active: row?.active ?? 0 }];
          }),
        ),
        newThisWeek: rows.reduce(
          (sum, row) => sum + countSince(row.firstSeen, since),
          0,
        ),
        topHooks: labels(hooks, competitor.domain),
        topAngles: labels(angles, competitor.domain),
      };
    }),
    topHooks: labels(hooks, null),
    topAngles: labels(angles, null),
  };
}
