import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, desc, eq, gte, isNull, ne, or, sql } from "drizzle-orm";
import { draftFailurePrefix } from "./domain-shared.js";
import { classifyInbound } from "./guards.js";
import { playbookReady } from "./playbook-shared.js";
import { currentPlaybook, getCampaign, suppression } from "./storage.js";
import { campaigns, drafts, leads, messages, sends, toolCalls } from "./tables.js";

export async function threadMessages(
  db: AppDatabase,
  threadId: string,
  limit = 100,
) {
  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.threadId, threadId))
    .orderBy(desc(messages.timestamp), desc(messages.id))
    .limit(limit);
  return rows.reverse();
}

export async function failedGeneration(
  db: AppDatabase,
  draft: typeof drafts.$inferSelect,
) {
  if (
    draft.status !== "blocked" ||
    !draft.guard ||
    draft.billedMicros === null ||
    draft.dealStatus !== null
  )
    return false;
  const [send] = await db
    .select({ id: sends.attemptKey })
    .from(sends)
    .where(eq(sends.draftId, draft.id));
  if (send) return false;
  if (draft.guard.startsWith(draftFailurePrefix)) return true;

  // Older failed drafts stored only the model error. Their call has no result.
  const [call] = await db
    .select({ status: toolCalls.status, result: toolCalls.result })
    .from(toolCalls)
    .where(eq(toolCalls.id, `reply:${draft.messageId}`));
  return call?.status === "failed" && call.result === null;
}

export async function draftCandidate(
  db: AppDatabase,
  threadId: string,
  retryFailed = false,
) {
  const thread = await threadMessages(db, threadId, 12);
  const last = thread.at(-1);
  if (!last || last.direction !== "inbound") return null;
  const campaign = await getCampaign(db, last.campaignId);
  if (!campaign.managed || campaign.mode === "off") return null;
  const playbook = await currentPlaybook(db, campaign.id);
  if (!playbookReady(playbook.markdown)) return null;
  const [existing] = await db
    .select()
    .from(drafts)
    .where(eq(drafts.messageId, last.id));
  if (existing && (!retryFailed || !(await failedGeneration(db, existing))))
    return null;
  const [prior] = await db
    .select({ guard: drafts.guard, dealStatus: drafts.dealStatus })
    .from(drafts)
    .where(
      and(
        eq(drafts.threadId, threadId),
        existing ? ne(drafts.id, existing.id) : undefined,
        or(
          sql`${drafts.guard} LIKE 'Escalated:%'`,
          and(eq(drafts.status, "sent"), eq(drafts.dealStatus, "declined")),
        ),
      ),
    )
    .limit(1);
  const [lead] = last.leadId
    ? await db
        .select({ guard: leads.guard })
        .from(leads)
        .where(eq(leads.id, last.leadId))
    : [];
  const guard =
    (await suppression(db, last.leadEmail)) ??
    lead?.guard ??
    last.guard ??
    classifyInbound(last) ??
    (prior ? (prior.guard ?? "Thread previously declined") : null);
  return { last, campaign, playbook, thread, guard, failedDraft: existing };
}

export async function pendingThreads(
  db: AppDatabase,
  count: number,
  campaignId?: string,
  scheduled = false,
) {
  const latest = db
    .selectDistinctOn([messages.threadId])
    .from(messages)
    .orderBy(messages.threadId, desc(messages.timestamp), desc(messages.id))
    .as("latest");
  return db
    .select({ threadId: latest.threadId })
    .from(latest)
    .innerJoin(campaigns, eq(campaigns.id, latest.campaignId))
    .leftJoin(drafts, eq(drafts.messageId, latest.id))
    .where(
      and(
        eq(latest.direction, "inbound"),
        isNull(drafts.id),
        eq(campaigns.managed, true),
        or(eq(campaigns.mode, "draft"), eq(campaigns.mode, "auto-send")),
        campaignId ? eq(campaigns.id, campaignId) : undefined,
        scheduled
          ? gte(latest.timestamp, sql`now() - interval '48 hours'`)
          : undefined,
        sql`exists (select 1 from "outbound"."playbooks" p where p.campaign_id = ${campaigns.id}
        and p.version = (select max(current.version) from "outbound"."playbooks" current where current.campaign_id = p.campaign_id)
        and length(trim(p.markdown)) >= 40 and position('FILL IN BEFORE GOING LIVE' in p.markdown) = 0)`,
      ),
    )
    .orderBy(desc(latest.timestamp), desc(latest.id))
    .limit(count);
}
