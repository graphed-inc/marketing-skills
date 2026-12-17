import { query } from "@graphed/cloud-sdk";
import { desc, eq } from "drizzle-orm";
import { empty } from "../inputs.js";
import { mappingDiagnostics, runs } from "../tables.js";

export default query({ input: empty }, async (_input, { db }) => {
  const latest = db.select({ id: runs.id }).from(runs)
    .innerJoin(mappingDiagnostics, eq(mappingDiagnostics.runId, runs.id))
    .orderBy(desc(runs.startedAt), desc(runs.id))
    .limit(1);
  const rows = await db.select().from(mappingDiagnostics)
    .where(eq(mappingDiagnostics.runId, latest))
    .orderBy(mappingDiagnostics.label);
  return {
    runId: rows[0]?.runId ?? null,
    batches: rows.map(({ label, batch }) => ({ label, ...batch })),
  };
});
