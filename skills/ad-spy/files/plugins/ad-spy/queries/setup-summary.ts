import { query } from "@graphed/cloud-sdk";
import { readCompetitorSummary } from "../competitor-summaries.js";
import { readTopGaps } from "../gaps.js";
import { empty, type Context } from "../inputs.js";
import { readSetupConfig } from "../setup-storage.js";

export default query({ input: empty }, async (_input, ctx: Context) => {
  const { step, config } = await readSetupConfig(ctx);
  if (step !== "done") return { summary: null };
  // Run sequentially because a legacy App may need to backfill both projections
  // in this transaction. Every backfill takes its own transaction-level lock.
  const summary = await readCompetitorSummary(ctx, config.competitors);
  const topGaps = await readTopGaps(ctx.db, config.brand.domain);
  return { summary: { ...summary, topGaps } };
});
