import { query } from "@graphed/cloud-sdk";
import { desc, eq } from "drizzle-orm";
import { page, type ReadContext } from "../inputs.js";
import { sends } from "../tables.js";

export default query(
  { input: page.omit({ search: true }) },
  ({ campaignId, page }, { db }: ReadContext) =>
    db
      .select()
      .from(sends)
      .where(campaignId ? eq(sends.campaignId, campaignId) : undefined)
      .orderBy(desc(sends.createdAt), desc(sends.attemptKey))
      .offset(page * 50)
      .limit(50),
);
