import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, eq, gt } from "drizzle-orm";
import type { Settings } from "./inputs.js";
import { buyerResearchSchema } from "./research.js";
import { toolCache } from "./tables.js";
import { cacheKey } from "./tool-results.js";

export const buyerResearchCache = "buyer-research:v1";
export const buyerResearchTtl = 7 * 24 * 60 * 60_000;
export type BuyerResearchInput = {
  config: Settings;
  exa: boolean;
  categoryHint: string;
};

export async function buyerResearchHash(input: BuyerResearchInput) {
  const { createHash } = await import("node:crypto");
  return createHash("sha256")
    .update(cacheKey(buyerResearchCache, input))
    .digest("hex");
}

export async function readBuyerResearch(
  db: AppDatabase,
  input: BuyerResearchInput,
) {
  const exact = await readCachedBuyerResearch(db, input);
  if (exact || !input.categoryHint) return exact;
  // The setup category guides a fresh search. Reuse workspace evidence
  // collected for the same settings and source selection when available.
  return readCachedBuyerResearch(db, { ...input, categoryHint: "" });
}

async function readCachedBuyerResearch(
  db: AppDatabase,
  input: BuyerResearchInput,
) {
  const inputHash = await buyerResearchHash(input);
  const [cached] = await db
    .select({ result: toolCache.result })
    .from(toolCache)
    .where(
      and(
        eq(toolCache.tool, buyerResearchCache),
        eq(toolCache.inputHash, inputHash),
        gt(toolCache.expiresAt, new Date().toISOString()),
      ),
    );
  return buyerResearchSchema.safeParse(cached?.result).data ?? null;
}
