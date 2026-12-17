import type { QueryTools } from "@graphed/cloud-sdk";
import { z } from "zod";
import { stripHtml } from "./agent.js";
import { classifyInbound, leadGuard } from "./guards.js";
import { vendorId } from "./settings-shared.js";

export type GatewayFetch = QueryTools["fetch"];
const api = "/api/v2";
export const PAGE_LIMIT = 25;
const LEAD_PAGE_LIMIT = 100;
export const MAX_LEAD_PAGES_PER_CAMPAIGN = 10;
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const list = <Item extends z.ZodType>(item: Item) =>
  z.object({
    items: z.array(item),
    next_starting_after: z.string().nullish(),
  });
const campaign = z.object({
  id: vendorId,
  name: z.string().default("Untitled campaign"),
  status: z.number().int().nullish(),
});
const analytics = z.object({
  campaign_id: vendorId,
  leads_count: z.number().optional(),
  contacted_count: z.number().optional(),
  emails_sent_count: z.number().optional(),
  open_count: z.number().optional(),
  open_count_unique: z.number().optional(),
  reply_count: z.number().optional(),
  reply_count_unique: z.number().optional(),
  bounced_count: z.number().optional(),
  unsubscribed_count: z.number().optional(),
});
const mail = z.object({
  id: vendorId,
  thread_id: vendorId.nullish(),
  campaign_id: vendorId.nullish(),
  lead_id: vendorId.nullish(),
  lead: optionalText,
  from_address_email: optionalText,
  to_address_email_list: optionalText,
  eaccount: optionalText,
  subject: optionalText,
  reply_to: optionalText,
  body_fallback_reason: optionalText,
  body: z.object({ text: optionalText, html: optionalText }).nullish(),
  timestamp_email: optionalText,
  timestamp_created: optionalText,
  ue_type: z.number().nullish(),
  is_auto_reply: z.union([z.boolean(), z.number()]).nullish(),
});
const lead = z.object({
  id: vendorId,
  campaign: vendorId.nullish(),
  email: optionalText,
  status: z.number().int(),
  lt_interest_status: z.number().int().nullish(),
  first_name: optionalText,
  last_name: optionalText,
  company_name: optionalText,
  email_open_count: z.number().int().nullish(),
  email_reply_count: z.number().int().nullish(),
});

class InstantlyHttpError extends Error {
  constructor(
    operation: string,
    readonly status: number,
  ) {
    super(`Instantly ${operation} returned ${status}.`);
  }
}

async function read<Item extends z.ZodType>(
  fetch: GatewayFetch,
  service: string,
  path: string,
  schema: Item,
  request: NonNullable<Parameters<GatewayFetch>[2]> = { method: "GET" },
) {
  const operation = `${request.method ?? "GET"} ${path.split("?")[0]}`;
  const { status, body } = await fetch(service, api + path, request);
  if (status < 200 || status >= 300)
    throw new InstantlyHttpError(operation, status);
  const result = schema.safeParse(JSON.parse(body));
  if (!result.success)
    throw new Error(`Instantly ${operation} returned an unexpected response.`);
  return result.data;
}

export async function readCampaigns(fetch: GatewayFetch, service: string) {
  return read(fetch, service, `/campaigns?limit=${PAGE_LIMIT}`, list(campaign));
}

export function readLead(fetch: GatewayFetch, service: string, id: string) {
  return read(fetch, service, "/leads/" + vendorId.parse(id), lead);
}

function parseLead(row: z.output<typeof lead>) {
  const email = row.email.trim().toLowerCase();
  if (!email || !row.campaign) return null;
  return {
    id: row.id,
    campaignId: row.campaign,
    email,
    firstName: row.first_name,
    lastName: row.last_name,
    companyName: row.company_name,
    openCount: row.email_open_count ?? 0,
    replyCount: row.email_reply_count ?? 0,
    guard: leadGuard(row.status, row.lt_interest_status),
  };
}

function parseEmail(item: z.output<typeof mail>) {
  const direction =
    item.ue_type === 2 ? ("inbound" as const) : ("outbound" as const);
  const from = item.from_address_email.trim().toLowerCase();
  const body = (
    item.body?.text.trim() || stripHtml(item.body?.html ?? "")
  ).slice(0, 24_000);
  const autoReply = item.is_auto_reply === true || item.is_auto_reply === 1;
  const timestamp = new Date(
    item.timestamp_created || item.timestamp_email,
  ).toJSON();
  const email = {
    id: item.id,
    threadId: item.thread_id ?? item.id,
    campaignId: item.campaign_id ?? "",
    leadId: item.lead_id ?? null,
    leadEmail: (
      item.lead ||
      (direction === "inbound"
        ? from
        : item.to_address_email_list.split(",")[0])
    )
      .trim()
      .toLowerCase(),
    mailbox: item.eaccount,
    subject: item.subject.slice(0, 500),
    body,
    from,
    timestamp,
    direction,
    autoReply,
  };
  const incomplete =
    item.body_fallback_reason || !body || !item.timestamp_created;
  const changedReplyTo =
    item.reply_to && from !== item.reply_to.trim().toLowerCase();
  const guard =
    direction === "inbound"
      ? (classifyInbound(email) ??
        (incomplete
          ? "Instantly returned an incomplete email"
          : changedReplyTo
            ? "Reply-To differs from the verified sender"
            : null))
      : null;
  return { ...email, guard };
}
export type SyncedMessage = ReturnType<typeof parseEmail>;

export async function recentEmail(fetch: GatewayFetch, service: string) {
  const page = await read(
    fetch,
    service,
    `/emails?limit=${PAGE_LIMIT}`,
    list(mail),
  );
  return {
    messages: page.items
      .filter(({ ue_type }) => ue_type === 1 || ue_type === 2 || ue_type === 3)
      .map(parseEmail),
    truncated: Boolean(page.next_starting_after),
  };
}

export async function readCampaignStats(fetch: GatewayFetch, service: string) {
  const page = await readCampaigns(fetch, service);
  const raw = await read(
    fetch,
    service,
    "/campaigns/analytics",
    z.union([
      z.array(analytics),
      z.object({ items: z.array(analytics) }),
      analytics,
    ]),
  );
  const stats = new Map(
    (Array.isArray(raw) ? raw : "items" in raw ? raw.items : [raw]).map(
      (row) => [row.campaign_id, row],
    ),
  );
  const campaigns = page.items.map((item) => {
    const value = stats.get(item.id);
    return {
      ...item,
      status: item.status ?? null,
      stats: {
        leads: value?.leads_count ?? 0,
        contacted: value?.contacted_count ?? 0,
        sent: value?.emails_sent_count ?? 0,
        opens: value?.open_count_unique ?? value?.open_count ?? 0,
        replies: value?.reply_count_unique ?? value?.reply_count ?? 0,
        bounced: value?.bounced_count ?? 0,
        unsubscribed: value?.unsubscribed_count ?? 0,
      },
    };
  });
  return { campaigns, truncated: Boolean(page.next_starting_after) };
}

export async function readLeadPage(
  fetch: GatewayFetch,
  service: string,
  campaign: string,
  cursor: string | null,
) {
  const page = await read(fetch, service, "/leads/list", list(lead), {
    method: "POST",
    body: JSON.stringify({
      campaign,
      limit: LEAD_PAGE_LIMIT,
      starting_after: cursor ?? undefined,
    }),
  });
  return {
    leads: page.items.flatMap((row) => {
      const parsed = parseLead(row);
      return parsed?.campaignId === campaign ? [parsed] : [];
    }),
    next: page.next_starting_after || null,
  };
}

/** Recent mail for the selected campaigns, with the current state of every lead in it. */
export async function readRecentMail(
  fetch: GatewayFetch,
  service: string,
  selected: string[],
) {
  const recent = await recentEmail(fetch, service);
  const messages = recent.messages.flatMap((message) =>
    message.timestamp && selected.includes(message.campaignId)
      ? [{ ...message, timestamp: message.timestamp }]
      : [],
  );
  const leadIds = [
    ...new Set(messages.flatMap(({ leadId }) => (leadId ? [leadId] : []))),
  ];
  const leads: NonNullable<ReturnType<typeof parseLead>>[] = [];
  for (let offset = 0; offset < leadIds.length; offset += 4) {
    const rows = await Promise.all(
      leadIds.slice(offset, offset + 4).map((id) =>
        readLead(fetch, service, id).catch((error) => {
          if (error instanceof InstantlyHttpError && error.status === 404)
            return null;
          throw error;
        }),
      ),
    );
    for (const row of rows) {
      const parsed = row && parseLead(row);
      if (parsed && selected.includes(parsed.campaignId)) leads.push(parsed);
    }
  }
  return { messages, leads, truncated: recent.truncated };
}
