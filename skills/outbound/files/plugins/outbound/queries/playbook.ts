import { query } from "@graphed/cloud-sdk";
import { campaignId, type ReadContext } from "../inputs.js";
import { currentPlaybook, getCampaign } from "../storage.js";

export default query(
  { input: campaignId },
  async ({ campaignId }, { db }: ReadContext) => {
    await getCampaign(db, campaignId);
    return currentPlaybook(db, campaignId);
  },
);
