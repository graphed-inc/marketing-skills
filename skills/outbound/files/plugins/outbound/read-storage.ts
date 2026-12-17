import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, asc, desc, eq, ilike, or } from "drizzle-orm";
import type { z } from "zod";
import type { inboxFilter, page } from "./inputs.js";
import { drafts, leads, messages } from "./tables.js";

const PAGE_SIZE = 20;
function like(text: string) {
  return `%${text.replace(/[\\%_]/g, "\\$&")}%`;
}
function paginate<Row>(rows: Row[]) {
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
}

export async function unibox(
  db: AppDatabase,
  input: z.output<typeof inboxFilter>,
) {
  const latest = db
    .selectDistinctOn([messages.threadId])
    .from(messages)
    .orderBy(messages.threadId, desc(messages.timestamp), desc(messages.id))
    .as("latest");
  const match = like(input.search);
  const rows = await db
    .select({
      id: latest.id,
      threadId: latest.threadId,
      campaignId: latest.campaignId,
      leadEmail: latest.leadEmail,
      from: latest.from,
      subject: latest.subject,
      body: latest.body,
      timestamp: latest.timestamp,
      direction: latest.direction,
      guard: drafts.guard,
      messageGuard: latest.guard,
      status: drafts.status,
      firstName: leads.firstName,
      lastName: leads.lastName,
    })
    .from(latest)
    .leftJoin(drafts, eq(drafts.messageId, latest.id))
    .leftJoin(leads, eq(leads.id, latest.leadId))
    .where(
      and(
        input.campaignId ? eq(latest.campaignId, input.campaignId) : undefined,
        input.status ? eq(drafts.status, input.status) : undefined,
        input.search
          ? or(
              ilike(latest.subject, match),
              ilike(latest.leadEmail, match),
              ilike(leads.firstName, match),
              ilike(leads.lastName, match),
            )
          : undefined,
      ),
    )
    .orderBy(desc(latest.timestamp), desc(latest.id))
    .offset(input.page * PAGE_SIZE)
    .limit(PAGE_SIZE + 1);
  return paginate(
    rows.map(({ firstName, lastName, messageGuard, ...row }) => ({
      ...row,
      body: row.body.slice(0, 180),
      guard: row.guard ?? messageGuard,
      name:
        [firstName, lastName].filter(Boolean).join(" ") ||
        row.leadEmail ||
        row.from,
    })),
  );
}

export async function listLeads(db: AppDatabase, input: z.output<typeof page>) {
  const match = like(input.search);
  return paginate(
    await db
      .select()
      .from(leads)
      .where(
        and(
          input.campaignId ? eq(leads.campaignId, input.campaignId) : undefined,
          input.search
            ? or(
                ilike(leads.email, match),
                ilike(leads.companyName, match),
                ilike(leads.firstName, match),
                ilike(leads.lastName, match),
              )
            : undefined,
        ),
      )
      .orderBy(asc(leads.email), asc(leads.id))
      .offset(input.page * PAGE_SIZE)
      .limit(PAGE_SIZE + 1),
  );
}
