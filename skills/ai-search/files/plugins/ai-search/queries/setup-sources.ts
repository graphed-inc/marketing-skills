import { matchesSite } from "../search-site.js";
import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { domain, type AiSearchContext } from "../inputs.js";
import {
  ga4Properties,
  preferredGa4Property,
  preferredSearchConsoleSite,
  searchConsoleSites,
} from "../warehouse.js";

export default query(
  {
    input: z.strictObject({
      domain,
      brand: z.string().trim().max(120).optional(),
    }),
  },
  async (
    input,
    ctx: { tools: Pick<AiSearchContext["tools"], "warehouse"> },
  ) => {
    const [sites, ga4] = await Promise.all([
      searchConsoleSites(ctx.tools.warehouse),
      ga4Properties(ctx.tools.warehouse),
    ]);
    return {
      sites: [
        ...new Set(
          sites
            .map(({ site }) => site)
            .filter((site) => matchesSite(input.domain, site)),
        ),
      ],
      properties: [
        ...new Map(ga4.map(({ property, label }) => [property, label])),
      ].map(([value, label]) => ({ value, label: `${label} (${value})` })),
      suggestedSite:
        preferredSearchConsoleSite(sites, input.domain)?.site ?? "",
      suggestedProperty:
        preferredGa4Property(ga4, input.domain, "auto", input.brand)
          ?.property ?? "",
    };
  },
);
