import type { AppDatabase } from "@graphed/cloud-sdk";
import { sql } from "drizzle-orm";
import { BOUNCED, OPTED_OUT } from "./guards.js";
import type {
  readCampaignStats,
  readLeadPage,
  readRecentMail,
} from "./instantly.js";
import type { Settings } from "./settings-shared.js";
import { campaigns, leads, messages } from "./tables.js";

export async function storeCampaigns(
  db: AppDatabase,
  rows: Awaited<ReturnType<typeof readCampaignStats>>["campaigns"],
  config: Settings,
) {
  for (const row of rows) {
    await db
      .insert(campaigns)
      .values({
        ...row,
        mode: "draft",
        managed: config.campaignIds.includes(row.id),
        dailySendCap: config.dailySendCap,
      })
      .onConflictDoUpdate({
        target: campaigns.id,
        set: {
          name: row.name,
          status: row.status,
          stats: row.stats,
          updatedAt: sql`now()`,
        },
      });
  }
}

export async function storeLeads(
  db: AppDatabase,
  rows: Awaited<ReturnType<typeof readLeadPage>>["leads"],
) {
  for (const row of rows) {
    await db
      .insert(leads)
      .values(row)
      .onConflictDoUpdate({
        target: leads.id,
        set: {
          ...row,
          guard: sql`case when ${leads.guard} in (${OPTED_OUT}, ${BOUNCED}) then ${leads.guard} else ${row.guard} end`,
        },
      });
  }
}

export async function storeMessages(
  db: AppDatabase,
  rows: Awaited<ReturnType<typeof readRecentMail>>["messages"],
) {
  for (const row of rows) {
    await db
      .insert(messages)
      .values(row)
      .onConflictDoUpdate({
        target: messages.id,
        set: {
          ...row,
          guard: sql`case when ${messages.guard} in (${OPTED_OUT}, ${BOUNCED}) then ${messages.guard} else ${row.guard} end`,
        },
      });
  }
}
