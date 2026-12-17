import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { BOUNCED, OPTED_OUT } from "./guards.js";
import { STARTER_PLAYBOOK } from "./playbook-shared.js";
import { settings, type Settings, type SetupStep } from "./settings-shared.js";
import { campaigns, leads, messages, playbooks, setup } from "./tables.js";

const workspace = "workspace";
export async function loadSetup(db: AppDatabase, defaults: Settings) {
  const [saved] = await db.select().from(setup).where(eq(setup.id, workspace));
  return {
    step: saved?.step ?? ("connect" as const),
    config: settings.parse(
      saved ? { ...defaults, ...saved.config } : { ...defaults, sync: false },
    ),
  };
}

export async function persistSetup(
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

export async function lockOutbound(db: AppDatabase) {
  await db.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('outbound:state'))`,
  );
}

export async function currentPlaybook(db: AppDatabase, campaignId: string) {
  const [row] = await db
    .select()
    .from(playbooks)
    .where(eq(playbooks.campaignId, campaignId))
    .orderBy(desc(playbooks.version))
    .limit(1);
  return (
    row ?? {
      campaignId,
      markdown: STARTER_PLAYBOOK,
      version: 0,
      createdAt: null,
    }
  );
}

export async function savePlaybook(
  db: AppDatabase,
  campaignId: string,
  markdown: string,
) {
  const current = await currentPlaybook(db, campaignId);
  if (current.markdown === markdown) return current;
  const [saved] = await db
    .insert(playbooks)
    .values({
      campaignId,
      markdown,
      version: current.version + 1,
    })
    .returning();
  if (!saved) throw new Error("Could not save the playbook.");
  return saved;
}

export async function getCampaign(db: AppDatabase, campaignId: string) {
  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.id, campaignId));
  if (!campaign) throw new Error("Campaign was not found.");
  return campaign;
}

export async function suppression(db: AppDatabase, email: string) {
  const [lead] = await db
    .select({ guard: leads.guard })
    .from(leads)
    .where(
      and(eq(leads.email, email), inArray(leads.guard, [OPTED_OUT, BOUNCED])),
    )
    .limit(1);
  const [message] = await db
    .select({ guard: messages.guard })
    .from(messages)
    .where(
      and(
        or(eq(messages.leadEmail, email), eq(messages.from, email)),
        inArray(messages.guard, [OPTED_OUT, BOUNCED]),
      ),
    )
    .limit(1);
  return lead?.guard ?? message?.guard ?? null;
}
