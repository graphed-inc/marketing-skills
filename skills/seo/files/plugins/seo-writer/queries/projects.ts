import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { voice, type WriterContext } from "../inputs.js";
import type { profiles } from "../tables.js";

type Project = Pick<typeof profiles.$inferSelect, "cms" | "cmsConnection"> & {
  dailyDrafts: number | null;
  id: string;
  name: string;
  domain: string;
  language: string;
  profile: string | null;
};

export default query(
  { input: z.strictObject({}) },
  async (_, ctx: WriterContext) => {
    const rows = await ctx.sql<Project>`
    SELECT p.id, p.name, p.domain, p.language, w.voice::text AS profile, w.cms, w.cms_connection AS "cmsConnection", (w.voice->>'dailyDrafts')::int AS "dailyDrafts"
    FROM "seo-research".projects p LEFT JOIN "seo-writer".profiles w ON w.project_id = p.id
    WHERE p.deleted_at IS NULL ORDER BY p.name, p.id
  `;
    return {
      defaultProjectId: ctx.settings.projectId,
      needsSeoResearch: rows.length === 0,
      projects: rows.map((row) => ({
        ...row,
        profile: row.profile ? voice.parse(JSON.parse(row.profile)) : null,
        dailyDrafts:
          row.id === ctx.settings.projectId
            ? (row.dailyDrafts ?? ctx.settings.dailyDrafts)
            : 0,
        hasProfile: row.profile !== null,
        cms: row.cms ?? ctx.settings.cms,
        cmsConnection: row.cms
          ? row.cmsConnection
          : (ctx.settings.cmsConnection ?? null),
      })),
    };
  },
);
