import type { ReplyMode } from "./playbook-shared.js";

export const OPTED_OUT = "Lead opted out";
export const BOUNCED = "Delivery bounced";
export const AUTOMATED = "Automated reply";
export const THREAD_SEND_CAP = 20;

export function classifyInbound(input: {
  from: string;
  subject: string;
  body: string;
  autoReply: boolean;
}) {
  const { from, subject, body, autoReply } = input;
  const current = body.split(
    /\n\s*(?:On .+ wrote:|[-]+\s*Original Message|>)/i,
  )[0];
  const text = `${subject}\n${current}`;
  if (
    /\b(?:unsubscrib(?:e|ing)|opt(?: me)?[ -]out|remove (?:me|my email)|take me off|delete my (?:email|data|details)|stop (?:sending|emailing|contacting)|do not (?:email|contact|send)|don['’]t (?:email|contact|send)|no more emails?|not contact me|cease contact)\b/i.test(
      text,
    )
  )
    return OPTED_OUT;
  if (
    /^(?:mailer-daemon|postmaster)@/i.test(from) ||
    /\b(?:undeliverable|delivery (?:status notification|fail(?:ed|ure)|has failed)|mail delivery subsystem|mailbox (?:full|not found)|address not found|returned mail)\b/i.test(
      text,
    )
  )
    return BOUNCED;
  if (
    autoReply ||
    /\b(?:out of (?:the )?office|automatic (?:reply|response)|auto[- ]?reply|automated (?:reply|response)|vacation responder|automatically generated)\b/i.test(
      text,
    )
  )
    return AUTOMATED;
  return null;
}

export function leadGuard(
  status: number | null,
  interestStatus: number | null = null,
) {
  if (status === -2) return OPTED_OUT;
  if (status === -1) return BOUNCED;
  if (interestStatus === 0) return AUTOMATED;
  if (status !== 1 && status !== 2 && status !== 3 && status !== -3)
    return "Instantly lead status could not be verified";
  if (status === -3 || interestStatus === -1 || interestStatus === -2)
    return "Lead declined or was marked skipped";
  return null;
}

export type SendOrigin = "human" | "auto";
export function sendGuard(input: {
  origin: SendOrigin;
  mode: ReplyMode;
  status: string;
  dailyCount: number;
  dailyCap: number;
  threadCount: number;
  latest: boolean;
  suppressed: string | null;
  duplicate: boolean;
  ready: boolean;
}) {
  if (input.suppressed) return input.suppressed;
  if (input.duplicate)
    return "A reply has already been attempted for this message";
  if (input.origin === "auto" && input.mode !== "auto-send")
    return "Auto-send is disabled";
  if (input.mode === "off") return "Replies are off for this campaign";
  if (input.origin === "human" && input.status !== "approved")
    return "Approve the draft before sending";
  if (input.origin === "auto" && input.status !== "drafted")
    return "The draft is awaiting a human decision";
  if (!input.ready) return "The playbook is incomplete or has changed";
  if (!input.latest) return "The thread has a newer message";
  if (input.dailyCount >= input.dailyCap)
    return "Daily campaign send cap reached";
  if (input.threadCount >= THREAD_SEND_CAP) return "Thread reply cap reached";
  return null;
}
