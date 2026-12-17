import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { pageInput, projectInput, type WriterContext } from "../inputs.js";
import { getProject } from "../sources.js";
import type { pages } from "../tables.js";

const sources = z.array(z.enum(["sitemap", "gsc", "draft"]));
type PageRow = Omit<typeof pages.$inferSelect, "sources"> & { sources: string };

export default query(
  { input: projectInput.extend(pageInput) },
  async (input, ctx: WriterContext) => {
    const project = await getProject(
      ctx.sql,
      input.projectId ?? ctx.settings.projectId,
    );
    const rows = await ctx.sql<PageRow>`
    SELECT project_id AS "projectId", url, title, clicks, sources::text, collected_at::text AS "collectedAt"
    FROM "seo-writer".pages WHERE project_id = ${project.id}
    ORDER BY clicks DESC, url LIMIT ${input.limit + 1}::int OFFSET ${input.offset}::int
  `;
    return {
      projectId: project.id,
      pages: rows
        .slice(0, input.limit)
        .map((row) => ({
          ...row,
          sources: sources.parse(JSON.parse(row.sources)),
        })),
      nextOffset: rows.length > input.limit ? input.offset + input.limit : null,
    };
  },
);
