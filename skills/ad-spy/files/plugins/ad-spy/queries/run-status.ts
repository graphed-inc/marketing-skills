import { query } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import { empty, identifier } from "../inputs.js";
import { runs } from "../tables.js";

export default query(
  { input: empty.extend({ runId: identifier }) },
  async ({ runId }, { db }) => {
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    return run ?? null;
  },
);
