import { action } from "@graphed/cloud-sdk";
import { and, eq, inArray } from "drizzle-orm";
import type { WriteContext } from "../inputs.js";
import { readCampaigns } from "../instantly.js";
import { settings, setupTransition, setupUpdate } from "../settings-shared.js";
import {
  getCampaign,
  loadSetup,
  lockOutbound,
  persistSetup,
  savePlaybook,
} from "../storage.js";
import { campaigns, toolCalls } from "../tables.js";

const zeroStats = {
  leads: 0,
  contacted: 0,
  sent: 0,
  opens: 0,
  replies: 0,
  bounced: 0,
  unsubscribed: 0,
};

export default action(
  { input: setupUpdate },
  async (input, { db, tools, settings: defaults }: WriteContext) => {
    await lockOutbound(db);
    const current = await loadSetup(db, defaults);
    const step = setupTransition(current.step, input.step);
    let config = { ...current.config, sync: false };
    switch (input.step) {
      case "connect": {
        const page = await readCampaigns(tools.fetch, input.externalService);
        config = settings.parse({
          ...config,
          externalService: input.externalService,
        });
        for (const row of page.items) {
          await db
            .insert(campaigns)
            .values({
              ...row,
              status: row.status ?? null,
              stats: zeroStats,
              dailySendCap: config.dailySendCap,
            })
            .onConflictDoUpdate({
              target: campaigns.id,
              set: { name: row.name, status: row.status ?? null },
            });
        }
        break;
      }
      case "campaigns": {
        const campaignIds = [...new Set(input.campaignIds)];
        const rows = await db
          .select({ id: campaigns.id })
          .from(campaigns)
          .where(inArray(campaigns.id, campaignIds));
        if (rows.length !== campaignIds.length)
          throw new Error(
            "Choose campaigns from the connected Instantly account.",
          );
        await db
          .update(campaigns)
          .set({ managed: true, mode: "draft" })
          .where(inArray(campaigns.id, campaignIds));
        config = { ...config, campaignIds };
        break;
      }
      case "playbook":
      case "test": {
        // The first paid call can fail while its repair produces the final result.
        const [run] = await db
          .select()
          .from(toolCalls)
          .where(
            and(
              eq(toolCalls.id, `test:${input.attempt}`),
              eq(
                toolCalls.tool,
                input.step === "playbook" ? "llm:starter" : "llm:sample",
              ),
            ),
          );
        if (
          !run?.result ||
          run.result.action === "failed" ||
          !run.campaignId ||
          !config.campaignIds.includes(run.campaignId)
        )
          throw new Error(
            "Complete the AI run for a selected campaign before continuing.",
          );
        if (input.step === "playbook") {
          if (run.campaignId !== input.campaignId)
            throw new Error("Use the starter generated for this campaign.");
          if (!(await getCampaign(db, input.campaignId)).managed)
            throw new Error("Choose a managed campaign.");
          await savePlaybook(db, input.campaignId, input.markdown);
        }
        break;
      }
    }
    return persistSetup(db, step, config);
  },
);
