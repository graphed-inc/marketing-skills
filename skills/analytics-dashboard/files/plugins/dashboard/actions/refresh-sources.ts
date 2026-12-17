import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { sourceTarget } from "../inputs.js";
import { refreshInline, sourceRefreshKey } from "../refresh-claims.js";
import { refreshCatalog } from "../source-catalog.js";

export default action(
  {
    input: z.object({
      target: sourceTarget,
      asOf: z.iso.datetime().optional(),
    }),
  },
  ({ target, asOf }, context) =>
    refreshInline(context, sourceRefreshKey(target), asOf, () =>
      refreshCatalog(target, context, { asOf }),
    ),
);
