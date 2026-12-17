import { useQuery } from "#imports";
import type { MaybeRefOrGetter } from "vue";
import { z } from "zod";
import { draftStatuses, sendStates } from "../../domain-shared";
import { REPLY_MODES } from "../../playbook-shared";

const campaign = z.object({
  id: z.string(),
  name: z.string(),
  status: z.number().nullable(),
  mode: z.enum(REPLY_MODES),
  managed: z.boolean(),
  dailySendCap: z.number(),
  stats: z.object({
    leads: z.number(),
    contacted: z.number(),
    sent: z.number(),
    opens: z.number(),
    replies: z.number(),
    bounced: z.number(),
    unsubscribed: z.number(),
  }),
});
export type ObCampaign = z.output<typeof campaign>;

const message = z.object({
  id: z.string(),
  campaignId: z.string(),
  leadEmail: z.string(),
  from: z.string(),
  subject: z.string(),
  body: z.string(),
  direction: z.enum(["inbound", "outbound"]),
  guard: z.string().nullable(),
  timestamp: z.string(),
});
const send = z.object({ state: z.enum(sendStates) });
const estimate = z.object({ label: z.string() });

export const obQuerySchemas = {
  campaigns: z.array(campaign),
  leads: z.object({
    rows: z.array(
      z.object({
        id: z.string(),
        campaignId: z.string(),
        firstName: z.string(),
        lastName: z.string(),
        companyName: z.string(),
        email: z.string(),
        guard: z.string().nullable(),
      }),
    ),
    hasMore: z.boolean(),
  }),
  playbook: z.object({ markdown: z.string(), version: z.number() }),
  sends: z.array(
    send.extend({
      attemptKey: z.string(),
      subject: z.string(),
      recipient: z.string(),
      reason: z.string().nullable(),
      responseStatus: z.number().nullable(),
      createdAt: z.string(),
    }),
  ),
  thread: z
    .object({
      messages: z.array(message).min(1),
      draft: z
        .object({
          id: z.string(),
          body: z.string(),
          subject: z.string(),
          status: z.enum(draftStatuses),
          guard: z.string().nullable(),
        })
        .nullable(),
      send: send.nullable(),
    })
    .nullable(),
  unibox: z.object({
    rows: z.array(
      message.extend({
        threadId: z.string(),
        name: z.string(),
        status: z.enum(draftStatuses).nullable(),
      }),
    ),
    hasMore: z.boolean(),
  }),
  usage: z.array(
    z.object({
      id: z.string(),
      tool: z.string(),
      status: z.enum(["reserved", "completed", "failed"]),
      credits: z.number().nullable(),
      estimated: z.boolean(),
      createdAt: z.string(),
    }),
  ),
  "sync-estimate": z.object({ day: estimate, month: estimate }),
};

type Json = z.output<ReturnType<typeof z.json>>;

export function useObQuery<T>(
  name: keyof typeof obQuerySchemas | "setup",
  schema: z.ZodType<T>,
  input: MaybeRefOrGetter<Json> = {},
) {
  return useQuery(`outbound/queries/${name}`, input, schema, {
    awaitInitial: false,
  });
}
