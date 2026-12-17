import { query } from "@graphed/cloud-sdk";
import { desc } from "drizzle-orm";
import { empty, pageFields } from "../inputs.js";
import { runs } from "../tables.js";

export default query(
  { input: empty.extend(pageFields) },
  async ({ limit, offset }, { db }) => {
    const rows = await db
      .select()
      .from(runs)
      .orderBy(desc(runs.startedAt), desc(runs.id))
      .limit(limit + 1)
      .offset(offset);
    return {
      runs: rows.slice(0, limit),
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  },
);
