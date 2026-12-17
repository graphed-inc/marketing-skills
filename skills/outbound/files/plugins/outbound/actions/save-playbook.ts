import { action } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import { savePlaybookInput, type WriteContext } from "../inputs.js";
import {
  currentPlaybook,
  getCampaign,
  loadSetup,
  lockOutbound,
  savePlaybook,
} from "../storage.js";
import { campaigns } from "../tables.js";

export default action(
  { input: savePlaybookInput },
  async ({ campaignId, markdown }, { db, settings }: WriteContext) => {
    await lockOutbound(db);
    const saved = await loadSetup(db, settings);
    const campaign = await getCampaign(db, campaignId);
    if (saved.step !== "done" || !campaign.managed)
      throw new Error("Finish setup and choose a managed campaign.");
    const current = await currentPlaybook(db, campaignId);
    if (current.markdown !== markdown && campaign.mode === "auto-send")
      await db
        .update(campaigns)
        .set({ mode: "draft" })
        .where(eq(campaigns.id, campaignId));
    return savePlaybook(db, campaignId, markdown);
  },
);
