import { query } from "@graphed/cloud-sdk";
import { desc, gte, sql } from "drizzle-orm";
import { creditEstimate } from "../ai-cost.js";
import { empty, type ReadContext } from "../inputs.js";
import { toolCalls } from "../tables.js";

export default query({ input: empty }, async (_, { db }: ReadContext) => {
  const rows = await db
    .select({
      id: toolCalls.id,
      tool: toolCalls.tool,
      status: toolCalls.status,
      billedMicros: toolCalls.billedMicros,
      estimated: toolCalls.estimated,
      createdAt: toolCalls.createdAt,
    })
    .from(toolCalls)
    .where(gte(toolCalls.createdAt, sql`now() - interval '30 days'`))
    .orderBy(desc(toolCalls.createdAt), desc(toolCalls.id))
    .limit(600);
  return rows.map((row) => ({
    ...row,
    credits:
      row.billedMicros === null
        ? null
        : creditEstimate(row.billedMicros).credits,
  }));
});
