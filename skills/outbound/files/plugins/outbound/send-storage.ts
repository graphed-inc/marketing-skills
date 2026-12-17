import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, desc, eq, gte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { validReply } from "./agent.js";
import {
  BOUNCED,
  OPTED_OUT,
  classifyInbound,
  sendGuard,
  type SendOrigin,
} from "./guards.js";
import { playbookReady } from "./playbook-shared.js";
import type { Settings } from "./settings-shared.js";
import type { Candidate, SendOutcome, SendStore } from "./sending.js";
import {
  currentPlaybook,
  getCampaign,
  loadSetup,
  suppression,
} from "./storage.js";
import { drafts, leads, messages, sends } from "./tables.js";

const address = z.email();
const utcDay = sql`date_trunc('day', now(), 'UTC')`;

async function localGuard(
  db: AppDatabase,
  defaults: Settings,
  draft: typeof drafts.$inferSelect,
  origin: SendOrigin,
  attemptKey?: string,
) {
  const { step, config } = await loadSetup(db, defaults);
  const campaign = await getCampaign(db, draft.campaignId);
  if (
    step !== "done" ||
    !campaign.managed ||
    (origin === "auto" && !config.sync)
  )
    return { reason: "Outbound automation or campaign management is disabled" };
  if (
    draft.status === "sent" ||
    draft.status === "discarded" ||
    draft.status === "blocked"
  )
    return { reason: draft.guard ?? "The draft has already been finalized" };
  const [target] = await db
    .select()
    .from(messages)
    .where(eq(messages.id, draft.messageId));
  if (
    !target ||
    target.direction !== "inbound" ||
    !target.leadId ||
    !address.safeParse(target.mailbox).success ||
    !address.safeParse(target.from).success ||
    target.leadEmail !== target.from ||
    target.campaignId !== campaign.id
  )
    return {
      reason: "The inbound sender or sending inbox could not be verified",
    };
  if (!validReply(draft.subject, draft.body))
    return { reason: "The reply is missing or malformed" };

  const [latest, tied] = await db
    .select()
    .from(messages)
    .where(eq(messages.threadId, target.threadId))
    .orderBy(desc(messages.timestamp), desc(messages.id))
    .limit(2);
  const [duplicate] = await db
    .select({ key: sends.attemptKey })
    .from(sends)
    .where(
      and(
        eq(sends.messageId, target.id),
        attemptKey ? ne(sends.attemptKey, attemptKey) : undefined,
      ),
    )
    .limit(1);
  const [daily] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sends)
    .where(
      and(
        eq(sends.campaignId, campaign.id),
        gte(sends.createdAt, utcDay),
        ne(sends.state, "blocked"),
        attemptKey ? ne(sends.attemptKey, attemptKey) : undefined,
      ),
    );
  const [thread] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sends)
    .where(
      and(
        eq(sends.threadId, target.threadId),
        ne(sends.state, "blocked"),
        attemptKey ? ne(sends.attemptKey, attemptKey) : undefined,
      ),
    );
  const [lead] = await db
    .select({ guard: leads.guard })
    .from(leads)
    .where(eq(leads.id, target.leadId));
  const [prior] = await db
    .select({ guard: drafts.guard, dealStatus: drafts.dealStatus })
    .from(drafts)
    .where(
      and(
        eq(drafts.threadId, target.threadId),
        or(
          sql`${drafts.guard} LIKE 'Escalated:%'`,
          and(eq(drafts.status, "sent"), eq(drafts.dealStatus, "declined")),
        ),
      ),
    )
    .limit(1);
  const playbook = await currentPlaybook(db, campaign.id);
  const reason = sendGuard({
    origin,
    mode: campaign.mode,
    status: draft.status,
    dailyCount: daily?.count ?? 0,
    dailyCap: campaign.dailySendCap,
    threadCount: thread?.count ?? 0,
    latest: latest?.id === target.id && tied?.timestamp !== target.timestamp,
    suppressed:
      draft.guard ??
      (await suppression(db, target.from)) ??
      lead?.guard ??
      target.guard ??
      classifyInbound(target) ??
      (prior ? (prior.guard ?? "Thread previously declined") : null),
    duplicate: Boolean(duplicate),
    ready:
      playbook.version === draft.playbookVersion &&
      playbookReady(playbook.markdown),
  });
  if (reason) return { reason };
  const candidate: Candidate = {
    id: draft.id,
    messageId: target.id,
    subject: draft.subject,
    body: draft.body,
    mailbox: target.mailbox,
    service: config.externalService,
    leadId: target.leadId,
    recipient: target.from,
    leadEmail: target.leadEmail,
    campaignId: campaign.id,
    threadId: target.threadId,
  };
  return { candidate };
}

function updateDraft(
  db: AppDatabase,
  id: string,
  status: "sent" | "blocked",
  guard: string | null,
) {
  return db
    .update(drafts)
    .set({ status, guard, updatedAt: sql`now()` })
    .where(
      and(
        eq(drafts.id, id),
        ne(drafts.status, "sent"),
        ne(drafts.status, "discarded"),
      ),
    );
}

export async function claimSend(
  db: AppDatabase,
  settings: Settings,
  id: string,
  origin: SendOrigin,
) {
  const [draft] = await db.select().from(drafts).where(eq(drafts.id, id));
  if (!draft) throw new Error("Draft was not found.");
  const [existing] = await db
    .select({ key: sends.attemptKey, state: sends.state })
    .from(sends)
    .where(eq(sends.messageId, draft.messageId));
  if (existing)
    return {
      state: existing.state === "reserved" ? "unverified" : existing.state,
      attemptKey: null,
    };
  const result = await localGuard(db, settings, draft, origin);
  if (!result.candidate) {
    // A caller lacking approval must never change the draft's disposition.
    return { state: "blocked", attemptKey: null, reason: result.reason };
  }
  const candidate = result.candidate;
  const attemptKey = `reply:${candidate.messageId}`;
  const [claim] = await db
    .insert(sends)
    .values({
      attemptKey,
      draftId: id,
      messageId: candidate.messageId,
      campaignId: candidate.campaignId,
      threadId: candidate.threadId,
      recipient: candidate.recipient,
      subject: candidate.subject,
      externalService: candidate.service,
      origin,
      state: "reserved",
    })
    .onConflictDoNothing()
    .returning({ attemptKey: sends.attemptKey });
  return {
    state: claim ? "reserved" : "unverified",
    attemptKey: claim?.attemptKey ?? null,
  };
}

export function sendStore(db: AppDatabase, settings: Settings): SendStore {
  async function finish(attemptKey: string, outcome: SendOutcome) {
    const [row] = await db
      .update(sends)
      .set({
        state: outcome.state,
        responseStatus: outcome.responseStatus,
        reason: outcome.reason,
        finishedAt: sql`now()`,
      })
      .where(and(eq(sends.attemptKey, attemptKey), eq(sends.state, "reserved")))
      .returning({ draftId: sends.draftId, recipient: sends.recipient });
    if (!row) return;
    if (outcome.reason === OPTED_OUT || outcome.reason === BOUNCED)
      await db
        .update(leads)
        .set({ guard: outcome.reason })
        .where(eq(leads.email, row.recipient));
    const reason =
      outcome.reason ??
      (outcome.state === "unverified"
        ? "Delivery is unverified. Inspect Instantly before responding separately."
        : `Instantly returned ${outcome.responseStatus ?? "an error"}.`);
    await updateDraft(
      db,
      row.draftId,
      outcome.state === "sent" ? "sent" : "blocked",
      outcome.state === "sent" ? null : reason,
    );
  }

  return {
    async candidate(attemptKey, origin) {
      const [row] = await db
        .select({
          draft: drafts,
          service: sends.externalService,
          currentDay: sql<boolean>`${sends.createdAt} >= ${utcDay}`,
        })
        .from(sends)
        .innerJoin(drafts, eq(sends.draftId, drafts.id))
        .where(
          and(
            eq(sends.attemptKey, attemptKey),
            eq(sends.origin, origin),
            eq(sends.state, "reserved"),
          ),
        );
      if (!row) return null;
      const result = await localGuard(
        db,
        settings,
        row.draft,
        origin,
        attemptKey,
      );
      if (row.currentDay && result.candidate?.service === row.service)
        return result.candidate;
      await finish(attemptKey, {
        state: "blocked",
        responseStatus: null,
        reason:
          result.reason ??
          "The send reservation expired or the connection changed.",
      });
      return null;
    },
    finish,
  };
}
