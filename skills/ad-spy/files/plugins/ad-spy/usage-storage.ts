import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { microsPerCredit } from "./budget.js";
import { toolCalls } from "./tables.js";

type Call = {
  tool: string;
  status: string;
  billedMicros: number | null;
  estimatedMicros: number;
};

export function spendMicros(rows: Call[], includeReservations: boolean) {
  return rows.reduce((total, row) => {
    return (
      total +
      (row.billedMicros ??
        (includeReservations && row.status === "reserved"
          ? row.estimatedMicros
          : 0))
    );
  }, 0);
}

function utcStart(dayOffset = 0) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - dayOffset);
  return date.toISOString();
}

export async function spentToday(db: AppDatabase, includeReservations = false) {
  const unbilled = isNull(toolCalls.billedMicros);
  const rows = await db
    .select({
      tool: toolCalls.tool,
      status: toolCalls.status,
      billedMicros: sql<string | null>`sum(${toolCalls.billedMicros})::text`,
      estimatedMicros: sql<string>`sum(${toolCalls.estimatedMicros})::text`,
    })
    .from(toolCalls)
    .where(gte(toolCalls.calledAt, utcStart()))
    .groupBy(toolCalls.tool, toolCalls.status, unbilled);
  return spendMicros(
    rows.map((row) => ({
      ...row,
      billedMicros: row.billedMicros === null ? null : Number(row.billedMicros),
      estimatedMicros: Number(row.estimatedMicros),
    })),
    includeReservations,
  );
}

export async function readUsage(
  db: AppDatabase,
  input: { days: number; runId?: string; limit: number; offset: number },
  limit: number,
) {
  const filter = and(
    gte(toolCalls.calledAt, utcStart(input.days - 1)),
    input.runId ? eq(toolCalls.runId, input.runId) : undefined,
  );
  const groups = await db
    .select({
      tool: toolCalls.tool,
      calls: sql<number>`count(*) FILTER (WHERE ${toolCalls.status} <> 'reserved')::int`,
      estimatedCalls: sql<number>`count(*) FILTER (WHERE ${toolCalls.estimated})::int`,
      micros: sql<string>`coalesce(sum(${toolCalls.billedMicros}), 0)::text`,
    })
    .from(toolCalls)
    .where(filter)
    .groupBy(toolCalls.tool)
    .orderBy(toolCalls.tool);
  const calls = await db
    .select()
    .from(toolCalls)
    .where(filter)
    .orderBy(desc(toolCalls.calledAt), desc(toolCalls.id))
    .limit(input.limit + 1)
    .offset(input.offset);
  const spent = await spentToday(db);
  const today = spent / microsPerCredit;
  const byTool = groups.map(({ tool, calls, micros, estimatedCalls }) => ({
    tool,
    calls,
    estimatedCalls,
    credits: Number(micros) / microsPerCredit,
  }));
  return {
    byTool,
    credits:
      Math.round(
        byTool.reduce((sum, row) => sum + row.credits, 0) * microsPerCredit,
      ) / microsPerCredit,
    llmCalls: byTool.reduce(
      (sum, row) => sum + (row.tool.startsWith("llm:") ? row.calls : 0),
      0,
    ),
    spentToday: today,
    dailyCreditLimit: limit,
    remainingToday:
      Math.max(0, limit * microsPerCredit - spent) / microsPerCredit,
    calls: calls.slice(0, input.limit),
    nextOffset: calls.length > input.limit ? input.offset + input.limit : null,
  };
}
