import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import {
  connection,
  projectInput,
  dailyDraftLimit,
  voice,
  type WriterContext,
} from "../inputs.js";
import { getProject } from "../sources.js";

const input = projectInput
  .extend({
    profile: voice,
    cms: z.enum(["none", "wordpress"]).optional(),
    cmsConnection: z.union([connection, z.literal("")]).optional(),
    dailyDrafts: dailyDraftLimit.optional(),
    confirmed: z.literal(true).optional(),
  })
  .refine(
    ({ cms, cmsConnection }) => cms !== "wordpress" || Boolean(cmsConnection),
    {
      path: ["cmsConnection"],
      message: "Enter the WordPress connection name",
    },
  );

export default action({ input }, async (input, ctx: WriterContext) => {
  const project = await getProject(
    ctx.sql,
    input.projectId ?? ctx.settings.projectId,
  );
  if (input.dailyDrafts !== undefined) {
    if (project.id !== ctx.settings.projectId)
      throw new Error("Daily drafts are scheduled for the default project");
    await ctx.sql`SELECT pg_advisory_xact_lock(hashtext(${`seo-writer:schedule:${project.id}`}))`;
    const [stored] = await ctx.sql<{ dailyDrafts: number | null }>`
      SELECT (voice->>'dailyDrafts')::int AS "dailyDrafts" FROM "seo-writer".profiles WHERE project_id = ${project.id}
    `;
    if (
      input.dailyDrafts > (stored?.dailyDrafts ?? ctx.settings.dailyDrafts) &&
      !input.confirmed
    )
      throw new Error("Confirm the cost before increasing daily drafts");
  }
  const saved = {
    ...input.profile,
    ...(input.dailyDrafts === undefined
      ? {}
      : { dailyDrafts: input.dailyDrafts }),
  };
  const cmsConnection =
    input.cms === "wordpress" ? (input.cmsConnection ?? null) : null;
  await ctx.sql`
    INSERT INTO "seo-writer".profiles (project_id, voice, cms, cms_connection)
    VALUES (${project.id}, ${JSON.stringify(saved)}::jsonb, ${input.cms ?? null}, ${cmsConnection})
    ON CONFLICT (project_id) DO UPDATE SET
      voice = jsonb_strip_nulls(jsonb_build_object('dailyDrafts', profiles.voice->'dailyDrafts') || excluded.voice),
      cms = coalesce(excluded.cms, profiles.cms),
      cms_connection = CASE WHEN excluded.cms IS NULL THEN profiles.cms_connection ELSE excluded.cms_connection END,
      updated_at = now()
  `;
  return { projectId: project.id, profile: input.profile };
});
