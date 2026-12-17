import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { ReadContext } from "../inputs.js";
import { readCampaigns } from "../instantly.js";
import { externalServiceName } from "../settings-shared.js";

export default query(
  { input: z.strictObject({ externalService: externalServiceName }) },
  async ({ externalService }, { tools }: ReadContext) => {
    const page = await readCampaigns(tools.fetch, externalService);
    return {
      campaigns: page.items,
      truncated: Boolean(page.next_starting_after),
    };
  },
);
