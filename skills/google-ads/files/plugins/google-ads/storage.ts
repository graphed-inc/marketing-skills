import type { AppDatabase } from "@graphed/cloud-sdk";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { normKey } from "./brand-guard.js";
import type { Draft } from "./domain-shared.js";
import { settings, type Settings } from "./settings-shared.js";
import type { SetupStep } from "./setup-shared.js";
import { proposals, setup } from "./tables.js";

const workspace = "workspace";
export async function readSetup(db: AppDatabase, defaults: Settings) {
  const [row] = await db.select().from(setup).where(eq(setup.id, workspace));
  return {
    step: row?.step ?? ("account" as const),
    config: settings.parse({ ...defaults, ...row?.config }),
  };
}
export async function writeSetup(
  db: AppDatabase,
  step: SetupStep,
  config: Settings,
) {
  await db
    .insert(setup)
    .values({ id: workspace, step, config })
    .onConflictDoUpdate({
      target: setup.id,
      set: { step, config, updatedAt: sql`now()` },
    });
  return { step, config };
}
export function accountKey(config: Settings) {
  return [
    config.customerId,
    config.warehouseSchema,
    config.campaigns.testing,
    config.campaigns.winners,
    config.campaigns.brand,
  ].join(":");
}
export function hash(input: string) {
  return createHash("sha256").update(input).digest("hex");
}
function fingerprintOf({ change }: Draft) {
  const target = "adGroupId" in change ? change.adGroupId : "";
  const detail = "term" in change ? normKey(change.term) : "";
  return hash(JSON.stringify([change.kind, change.campaignId, target, detail]));
}
export async function storeDrafts(
  db: AppDatabase,
  config: Settings,
  attempt: string,
  drafts: Draft[],
  reviewId?: string,
) {
  await db.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('google-ads:proposals'))`,
  );
  const account = accountKey(config);
  const existing = await db
    .select({ fingerprint: proposals.fingerprint })
    .from(proposals)
    .where(
      and(
        eq(proposals.account, account),
        inArray(proposals.status, ["approved", "proposed"]),
      ),
    );
  const pending = new Set(existing.map(({ fingerprint }) => fingerprint));
  const rows = drafts.flatMap((draft) => {
    const fingerprint = fingerprintOf(draft);
    if (pending.has(fingerprint)) return [];
    pending.add(fingerprint);
    return [
      {
        ...draft,
        reviewId,
        id: hash(`${attempt}:${fingerprint}`),
        attempt,
        account,
        fingerprint,
        status: "proposed" as const,
      },
    ];
  });
  if (!rows.length) return 0;
  return (
    await db
      .insert(proposals)
      .values(rows)
      .onConflictDoNothing()
      .returning({ id: proposals.id })
  ).length;
}
export async function listProposals(db: AppDatabase, config: Settings) {
  return db
    .select()
    .from(proposals)
    .where(eq(proposals.account, accountKey(config)))
    .orderBy(desc(proposals.createdAt), proposals.id);
}
