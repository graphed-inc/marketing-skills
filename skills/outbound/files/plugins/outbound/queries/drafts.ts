import { query } from "@graphed/cloud-sdk";
import { and, desc, eq } from "drizzle-orm";
import { inboxFilter, type ReadContext } from "../inputs.js";
import { drafts } from "../tables.js";

export default query(
  { input: inboxFilter.omit({ search: true }) },
  ({ campaignId, status, page }, { db }: ReadContext) =>
    db
      .select()
      .from(drafts)
      .where(
        and(
          campaignId ? eq(drafts.campaignId, campaignId) : undefined,
          status ? eq(drafts.status, status) : undefined,
        ),
      )
      .orderBy(desc(drafts.createdAt), desc(drafts.id))
      .offset(page * 50)
      .limit(50),
);
