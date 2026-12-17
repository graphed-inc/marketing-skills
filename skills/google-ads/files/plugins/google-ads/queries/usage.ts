import { query } from "@graphed/cloud-sdk";
import { desc } from "drizzle-orm";
import { empty, type ReadContext } from "../inputs.js";
import { toolCalls } from "../tables.js";
export default query({ input: empty }, async (_, { db }: ReadContext) =>
  db
    .select({
      id: toolCalls.id,
      tool: toolCalls.tool,
      billedMicros: toolCalls.billedMicros,
      estimated: toolCalls.estimated,
      status: toolCalls.status,
      createdAt: toolCalls.createdAt,
    })
    .from(toolCalls)
    .orderBy(desc(toolCalls.createdAt))
    .limit(100),
);
