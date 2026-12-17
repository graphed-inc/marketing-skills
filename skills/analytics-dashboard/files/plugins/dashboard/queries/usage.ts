import { query } from "@graphed/cloud-sdk";
import { desc, gte, sql, sum } from "drizzle-orm";
import { z } from "zod";
import type { ReadContext } from "../inputs.js";
import { toolCalls } from "../tables.js";
import { summarizeUsage } from "../usage.js";

const input = z.object({
  days: z.number().int().min(1).max(365).default(30),
});

export default query({ input }, async ({ days }, { db }: Pick<ReadContext, "db">) => {
  const inPeriod = gte(
    toolCalls.calledAt,
    sql`now() - make_interval(days => ${days})`,
  );
  const [totals, rows] = await Promise.all([
    db
      .select({
        estimated: toolCalls.estimated,
        billedMicros: sum(toolCalls.billedMicros).mapWith(Number),
      })
      .from(toolCalls)
      .where(inPeriod)
      .groupBy(toolCalls.estimated),
    db
      .select({
        runId: sql<string>`coalesce(${toolCalls.toolRunId}, ${toolCalls.runId})`,
        attempt: toolCalls.attempt,
        model: toolCalls.model,
        billedMicros: toolCalls.billedMicros,
        estimated: toolCalls.estimated,
        calledAt: toolCalls.calledAt,
      })
      .from(toolCalls)
      .where(inPeriod)
      .orderBy(desc(toolCalls.calledAt))
      .limit(500),
  ]);
  return summarizeUsage(rows, totals);
});
