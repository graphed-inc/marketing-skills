import { z } from "zod";
import { textToHtml } from "./agent.js";
import { BOUNCED, OPTED_OUT, leadGuard, type SendOrigin } from "./guards.js";
import { readLead, recentEmail, type GatewayFetch } from "./instantly.js";
import type { ReplyMode } from "./playbook-shared.js";

export type Candidate = {
  id: string;
  messageId: string;
  mailbox: string;
  subject: string;
  body: string;
  service: string;
  leadId: string;
  leadEmail: string;
  recipient: string;
  campaignId: string;
  threadId: string;
};
export type SendOutcome = {
  state: "sent" | "failed" | "unverified" | "blocked";
  responseStatus: number | null;
  reason?: string;
};
export type SendStore = {
  candidate(attemptKey: string, origin: SendOrigin): Promise<Candidate | null>;
  finish(attemptKey: string, outcome: SendOutcome): Promise<void>;
};

const sendFailure = z.object({ send_outcome_unknown: z.boolean().optional() });
function providerOutcome(status: number, body: string): SendOutcome {
  if (status >= 200 && status < 300)
    return { state: "sent", responseStatus: status };
  let ambiguous = status >= 500 || status < 400;
  if (status === 400) {
    try {
      const details = sendFailure.safeParse(JSON.parse(body));
      ambiguous =
        !details.success || details.data.send_outcome_unknown === true;
    } catch {
      ambiguous = true;
    }
  }
  return { state: ambiguous ? "unverified" : "failed", responseStatus: status };
}

async function remoteGuard(fetch: GatewayFetch, candidate: Candidate) {
  const lead = await readLead(fetch, candidate.service, candidate.leadId);
  const reason = leadGuard(lead.status, lead.lt_interest_status);
  if (reason) return reason;
  if (
    lead.email.trim().toLowerCase() !== candidate.leadEmail ||
    candidate.recipient !== candidate.leadEmail ||
    lead.campaign !== candidate.campaignId
  )
    return "Instantly lead identity could not be verified";
  const feed = await recentEmail(fetch, candidate.service);
  const suppression = feed.messages.find(
    (message) =>
      (message.leadEmail === candidate.leadEmail ||
        message.from === candidate.recipient) &&
      (message.guard === OPTED_OUT || message.guard === BOUNCED),
  )?.guard;
  if (suppression) return suppression;
  const thread = feed.messages.filter(
    ({ threadId }) => threadId === candidate.threadId,
  );
  const target = thread.find(
    ({ id: messageId }) => messageId === candidate.messageId,
  );
  if (
    !target ||
    !target.timestamp ||
    !thread.every(
      (message) =>
        message.id === target.id ||
        Boolean(
          message.timestamp &&
          target.timestamp &&
          message.timestamp < target.timestamp,
        ),
    )
  )
    return "The latest message could not be verified in Instantly";
  if (
    target.direction !== "inbound" ||
    target.from !== candidate.recipient ||
    target.mailbox !== candidate.mailbox ||
    target.leadId !== candidate.leadId ||
    target.campaignId !== candidate.campaignId
  )
    return "Instantly reply target could not be verified";
  return target.guard;
}

export async function executeSend(
  store: SendStore,
  fetch: GatewayFetch,
  attemptKey: string,
  origin: SendOrigin,
  stepAttempt: number,
) {
  if (stepAttempt !== 1) return { state: "unverified" };
  const request = await store.candidate(attemptKey, origin);
  if (!request) return { state: "blocked" };
  const reason = await remoteGuard(fetch, request).catch(
    () => "Instantly suppression and thread could not be verified",
  );
  if (reason) {
    await store.finish(attemptKey, {
      state: "blocked",
      responseStatus: null,
      reason,
    });
    return { state: "blocked" };
  }
  const post = async (): Promise<SendOutcome> => {
    try {
      const { status, body } = await fetch(
        request.service,
        "/api/v2/emails/reply",
        {
          method: "POST",
          body: JSON.stringify({
            reply_to_uuid: request.messageId,
            eaccount: request.mailbox,
            subject: request.subject,
            body: { text: request.body, html: textToHtml(request.body) },
          }),
        },
      );
      return providerOutcome(status, body);
    } catch {
      return { state: "unverified", responseStatus: null };
    }
  };
  const outcome = await post();
  await store.finish(attemptKey, outcome);
  return { state: outcome.state };
}

export async function scheduleReply({
  mode,
  draftId,
  send,
}: {
  mode: ReplyMode;
  draftId: string;
  send: (id: string) => Promise<{ state: string }>;
}) {
  return mode === "auto-send" ? send(draftId) : { state: "skipped" };
}
