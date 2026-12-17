import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, eq, gte, sql } from "drizzle-orm";
import { microsPerCredit } from "./ai-cost.js";
import type { PaidRequest, Reservation, Settled } from "./execution.js";
import type { Settings } from "./settings-shared.js";
import { lock, readSetup, renewRun } from "./storage.js";
import { toolCalls } from "./tables.js";

const quoteMarker = "internal:quote";
const today = () => new Date().toISOString().slice(0, 10) + "T00:00:00.000Z";

export async function claimQuote(db: AppDatabase, key: string, runId: string) {
  await lock(db);
  const id = `quote:${key}`;
  await db
    .insert(toolCalls)
    .values({
      key: id,
      runId,
      tool: quoteMarker,
      status: "settled",
      estimatedMicros: 0,
      billedMicros: 0,
    })
    .onConflictDoNothing();
  const [row] = await db
    .select({ owner: toolCalls.runId })
    .from(toolCalls)
    .where(eq(toolCalls.key, id));
  if (row?.owner !== runId)
    throw new Error(
      "This estimate was already used. Request a fresh estimate to run again.",
    );
}

export async function usage(db: AppDatabase) {
  const [totals] = await db
    .select({
      billed: sql<string>`coalesce(sum(${toolCalls.billedMicros}) filter (where not ${toolCalls.estimated}), 0)::text`,
      unpriced: sql<number>`count(*) filter (where ${toolCalls.estimated} and ${toolCalls.status} in ('settled', 'failed'))::int`,
      estimated: sql<string>`coalesce(sum(coalesce(${toolCalls.billedMicros}, ${toolCalls.estimatedMicros})) filter (where ${toolCalls.estimated} and ${toolCalls.status} in ('settled', 'failed')), 0)::text`,
      reserved: sql<string>`coalesce(sum(${toolCalls.estimatedMicros}) filter (where ${toolCalls.status} = 'reserved'), 0)::text`,
    })
    .from(toolCalls)
    .where(
      and(
        gte(toolCalls.createdAt, today()),
        sql`${toolCalls.tool} <> ${quoteMarker}`,
      ),
    );
  return {
    billedMicros: Number(totals?.billed ?? 0),
    unpricedCalls: totals?.unpriced ?? 0,
    estimatedMicros: Number(totals?.estimated ?? 0),
    reservedMicros: Number(totals?.reserved ?? 0),
  };
}

export async function reserve(
  db: AppDatabase,
  defaults: Settings,
  request: PaidRequest,
  limitMicros: number,
): Promise<Reservation> {
  await renewRun(db, request.runId);
  const [prior] = await db
    .select()
    .from(toolCalls)
    .where(eq(toolCalls.key, request.key));
  if (prior?.status === "settled" || prior?.status === "failed") return { state: "settled", result: prior };
  if (prior)
    return { state: prior.runId === request.runId ? "reserved" : "pending" };
  const { settings } = await readSetup(db, defaults);
  const ceiling = Math.min(
    limitMicros,
    Math.floor(settings.dailyCreditLimit * microsPerCredit),
  );
  const totals = await usage(db);
  if (
    totals.billedMicros +
      totals.estimatedMicros +
      totals.reservedMicros +
      request.micros >
    ceiling
  )
    return { state: "budget" };
  await db.insert(toolCalls).values({
    key: request.key,
    runId: request.runId,
    tool: request.tool,
    estimatedMicros: request.micros,
    status: "reserved",
  });
  return { state: "reserved" };
}

export async function settle(db: AppDatabase, result: Settled) {
  await lock(db);
  await db
    .update(toolCalls)
    .set({ ...result, status: result.error === null ? "settled" : "failed" })
    .where(
      and(eq(toolCalls.key, result.key), eq(toolCalls.status, "reserved")),
    );
}
