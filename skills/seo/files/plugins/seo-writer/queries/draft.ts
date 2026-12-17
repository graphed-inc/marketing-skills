import { query } from "@graphed/cloud-sdk";
import { id, itemInput, type WriterContext } from "../inputs.js";
import { latestBrief, latestDraft, readItem } from "../queue-storage.js";
import type { drafts } from "../tables.js";

type Version = Pick<
  typeof drafts.$inferSelect,
  "id" | "version" | "briefId" | "remoteId" | "remoteUrl" | "createdAt"
>;

export default query(
  { input: itemInput.extend({ draftId: id.optional() }) },
  async (input, ctx: WriterContext) => {
    const item = await readItem(
      ctx.sql,
      input.projectId ?? ctx.settings.projectId,
      input.itemId,
    );
    const [draft, versions] = await Promise.all([
      latestDraft(ctx.sql, item.id, input.draftId),
      ctx.sql<Version>`
      SELECT id, version, brief_id AS "briefId", remote_id AS "remoteId", remote_url AS "remoteUrl", created_at::text AS "createdAt"
      FROM "seo-writer".drafts WHERE item_id = ${item.id} ORDER BY version DESC
    `,
    ]);
    const brief = draft
      ? await latestBrief(ctx.sql, item.id, draft.briefId)
      : null;
    return {
      itemId: item.id,
      keyword: item.keyword,
      draft,
      versions,
      links: brief?.result.links ?? null,
    };
  },
);
