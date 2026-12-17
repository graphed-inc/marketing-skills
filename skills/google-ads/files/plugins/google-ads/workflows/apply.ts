import { withStepContext, type StepContext } from "@graphed/cloud-sdk";
import { and, eq, gte, sql } from "drizzle-orm";
import { createAdsWriter } from "../ads-writer.js";
import { applyBatch } from "../apply.js";
import { collectReview } from "../review.js";
import type { Settings } from "../settings-shared.js";
import { accountKey, readSetup } from "../storage.js";
import { mutations, proposals } from "../tables.js";

async function applyStep() {
  "use step";
  return withStepContext((ctx: StepContext<Settings>) =>
    ctx.db.transaction(async (db) => {
      await db.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('google-ads:apply'))`,
      );
      const { config } = await readSetup(db, ctx.settings);
      const writer = createAdsWriter();
      if (!config.writes.enabled)
        return applyBatch(
          config,
          [],
          { lagHours: null, negatives: 0, budgets: 0 },
          writer,
          async () => {},
        );
      const account = accountKey(config);
      const approved = await db
        .select()
        .from(proposals)
        .where(
          and(eq(proposals.account, account), eq(proposals.status, "approved")),
        )
        .orderBy(proposals.createdAt, proposals.id)
        .for("update");
      if (!approved.length) return { ok: true };
      const { overview, groups, keywords, campaignBudgets, terms, winners } =
        await collectReview(
          config,
          ctx.tools,
          approved.flatMap(({ change }) =>
            "term" in change ? [change.term] : [],
          ),
        );
      const today = new Date().toISOString().slice(0, 10) + "T00:00:00Z";
      const prior = await db
        .select({ kind: mutations.kind })
        .from(mutations)
        .where(
          and(eq(mutations.account, account), gte(mutations.createdAt, today)),
        );
      return applyBatch(
        config,
        approved,
        {
          overview,
          groups,
          keywords,
          campaignBudgets,
          terms,
          winners,
          lagHours: overview.lagHours,
          negatives: prior.filter(
            ({ kind }) => kind === "negative" || kind === "promote",
          ).length,
          budgets: prior.filter(({ kind }) => kind === "budget").length,
        },
        writer,
        async ({ id, status, guard, mutation }) => {
          if (mutation) {
            const kind = approved.find((item) => item.id === id)?.kind;
            if (!kind) throw new Error("Missing approved proposal.");
            await db
              .insert(mutations)
              .values({
                id,
                proposalId: id,
                account,
                kind,
                status,
                ...mutation,
              })
              .onConflictDoNothing();
          }
          await db
            .update(proposals)
            .set({ status, guard })
            .where(and(eq(proposals.id, id), eq(proposals.status, "approved")));
        },
      );
    }),
  );
}
export async function runApply() {
  "use workflow";
  return applyStep();
}
