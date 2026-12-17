import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { boardSelection } from "../inputs.js";
import { readBoardSnapshot } from "../board-snapshots.js";
import { boardRefreshKey, refreshInline } from "../refresh-claims.js";

export default action(
  {
    input: z.object({
      selection: boardSelection,
      asOf: z.iso.datetime().optional(),
    }),
  },
  async ({ selection, asOf }, context) => {
    const claim = await boardRefreshKey(context.db, selection);
    if (!claim) return { refreshed: true };
    return refreshInline(context, claim.key, asOf, async () => {
      await readBoardSnapshot(claim.selection, context, { asOf });
    });
  },
);
