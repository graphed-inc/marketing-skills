import { and, eq } from "drizzle-orm";
import {
  adGroupOnlyNotice,
  isAdGroupOnly,
  type ProposalStatus,
} from "./domain-shared.js";
import type { WriteContext } from "./inputs.js";
import { accountKey, readSetup } from "./storage.js";
import { proposals } from "./tables.js";

export async function decide(
  id: string,
  status: "approved" | "rejected",
  ctx: Pick<WriteContext, "db" | "settings">,
) {
  const { config } = await readSetup(ctx.db, ctx.settings);
  return ctx.db.transaction(async (db) => {
    const [current] = await db
      .select({
        status: proposals.status,
        change: proposals.change,
        evidence: proposals.evidence,
      })
      .from(proposals)
      .where(
        and(eq(proposals.id, id), eq(proposals.account, accountKey(config))),
      )
      .for("update");
    const outdated = current !== undefined && isAdGroupOnly(current);
    const open: ProposalStatus[] = outdated
      ? ["proposed", "approved", status]
      : ["proposed", status];
    if (!current || !open.includes(current.status))
      throw new Error("This proposal is no longer awaiting a decision.");
    if (outdated && status === "approved") throw new Error(adGroupOnlyNotice);
    const [row] = await db
      .update(proposals)
      .set({ status })
      .where(eq(proposals.id, id))
      .returning({ id: proposals.id, status: proposals.status });
    if (!row) throw new Error("This proposal no longer exists.");
    return row;
  });
}
