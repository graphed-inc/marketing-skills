import { withStepContext } from "@graphed/cloud-sdk";
import { desc, eq, notInArray } from "drizzle-orm";
import { retainedMappingRuns, type MappingBatch } from "../mapping-diagnostics.js";
import { mappingDiagnostics, runs } from "../tables.js";

export async function saveMappingBatch(runId: string, label: string, batch: MappingBatch) {
  "use step";
  try {
    await withStepContext(async ({ db, sql }) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${"ad-spy:mapping-diagnostics"}))`;
      await db.insert(mappingDiagnostics).values({ runId, label, batch })
        .onConflictDoUpdate({
          target: [mappingDiagnostics.runId, mappingDiagnostics.label],
          set: { batch },
        });

      // The step's App DB scope holds one transaction across the upsert and prune.
      const latest = db.select({ id: runs.id }).from(runs)
        .innerJoin(mappingDiagnostics, eq(mappingDiagnostics.runId, runs.id))
        .groupBy(runs.id)
        .orderBy(desc(runs.startedAt), desc(runs.id))
        .limit(retainedMappingRuns);
      await db.delete(mappingDiagnostics).where(notInArray(mappingDiagnostics.runId, latest));
    });
  } catch (error) {
    console.warn("Could not save Ad Spy mapping diagnostics", {
      runId,
      label,
      error: error instanceof Error ? error.name : "Write failed",
    });
  }
}
