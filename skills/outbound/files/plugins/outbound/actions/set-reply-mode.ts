import { action } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import type { WriteContext } from "../inputs.js";
import { playbookReady } from "../playbook-shared.js";
import { modeUpdate } from "../settings-shared.js";
import {
  currentPlaybook,
  getCampaign,
  loadSetup,
  lockOutbound,
} from "../storage.js";
import { campaigns } from "../tables.js";

export default action(
  { input: modeUpdate },
  async (input, { db, settings }: WriteContext) => {
    await lockOutbound(db);
    const { step } = await loadSetup(db, settings);
    if (step !== "done") throw new Error("Finish setup first.");
    const campaign = await getCampaign(db, input.campaignId);
    if (!campaign.managed) throw new Error("Choose a managed campaign.");
    if (
      input.mode === "auto-send" &&
      !playbookReady((await currentPlaybook(db, campaign.id)).markdown)
    )
      throw new Error("Complete the playbook before enabling auto-send.");
    const [updated] = await db
      .update(campaigns)
      .set({
        mode: input.mode,
        dailySendCap: input.dailySendCap ?? campaign.dailySendCap,
      })
      .where(eq(campaigns.id, campaign.id))
      .returning();
    return updated ?? campaign;
  },
);
