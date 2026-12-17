import { z } from "zod";
import { query } from "@graphed/cloud-sdk";
import { searchConsoleInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { readReports } from "../reports.js";
import { readRankSummary } from "./rank-summary.js";
import { searchConsoleReport } from "../search-console.js";
import { readGa4 } from "../ga4.js";

export default query(
  {
    input: searchConsoleInput.extend({
      summaryOnly: z.boolean().default(false),
    }),
  },
  async (
    input,
    ctx: Pick<SeoContext, "sql" | "settings"> & {
      tools: Pick<SeoContext["tools"], "warehouse">;
    },
  ) => {
    const project = await getProject(ctx.sql, ctx.settings, input.projectId);
    const warehouse = ctx.tools.warehouse;
    const range = {
      ...input,
      ...project,
    };
    const latest = async (
      kind:
        | "site-audit"
        | "keyword-gap"
        | "backlinks"
        | "link-gap"
        | "local-grid"
        | "site-overview",
    ) =>
      (
        await readReports(ctx.sql, {
          projectId: project.id,
          domain: project.domain,
          kind,
          limit: 1,
        })
      )[0] ?? null;
    if (input.summaryOnly) {
      const [gsc, tracked, gap, siteOverview] = await Promise.all([
        searchConsoleReport(warehouse, range, false),
        ctx.sql<{ tracked: number }>`
          SELECT count(*)::int AS tracked FROM "seo-research".tracked_keywords
          WHERE project_id = ${project.id} AND domain = ${project.domain}
            AND location = ${project.location}::int AND language = ${project.language}
        `,
        ctx.sql<{ found: boolean }>`
          SELECT EXISTS (
            SELECT 1 FROM "seo-research".reports
            WHERE project_id = ${project.id} AND domain = ${project.domain} AND kind = 'keyword-gap'
          ) AS found
        `,
        latest("site-overview"),
      ]);
      return {
        project,
        gsc,
        ranks: { tracked: tracked[0]?.tracked ?? 0 },
        gap: gap[0]?.found ?? false,
        siteOverview,
      };
    }
    const [
      gsc,
      ga4,
      positions,
      audit,
      gap,
      backlinks,
      linkGap,
      localGrid,
      siteOverview,
    ] = await Promise.all([
      searchConsoleReport(warehouse, range),
      readGa4(
        warehouse,
        project.domain,
        input.days,
        project.ga4Property,
        project.brandTerms,
      ),
      readRankSummary(
        { projectId: project.id, historyDays: 90, compareDays: 7 },
        ctx,
      ),
      latest("site-audit"),
      latest("keyword-gap"),
      latest("backlinks"),
      latest("link-gap"),
      latest("local-grid"),
      latest("site-overview"),
    ]);
    const ranked = positions.flatMap(({ position }) => position ?? []);
    const engagement = new Map(
      ga4.connected ? ga4.pages.map((page) => [page.page, page]) : [],
    );
    const pages = gsc.pages.map((row) => {
      let path = row.page;
      try {
        path = new URL(path).pathname;
      } catch {
        /* Already a path. */
      }
      const metrics = engagement.get(path);
      return metrics
        ? {
            ...row,
            sessions: metrics.sessions,
            engaged: metrics.engaged,
            engagementRate: metrics.engagementRate,
            keyEvents: metrics.keyEvents,
            revenue: metrics.revenue,
          }
        : row;
    });
    return {
      project,
      ga4,
      gsc: { ...gsc, pages },
      ranks: {
        tracked: positions.length,
        top3: ranked.filter((value) => value <= 3).length,
        top10: ranked.filter((value) => value <= 10).length,
        up: positions.filter((row) => (row.change ?? 0) > 0).length,
        down: positions.filter((row) => (row.change ?? 0) < 0).length,
        movers: positions
          .flatMap(({ keyword, position, change }) =>
            change ? [{ keyword, position, change }] : [],
          )
          .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
          .slice(0, 8),
      },
      audit,
      gap,
      backlinks,
      linkGap,
      localGrid,
      siteOverview,
    };
  },
);
