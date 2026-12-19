import { matchesSite } from "../search-site.js";
import { query } from "@graphed/cloud-sdk";
import { domain, keywords, type SeoContext } from "../inputs.js";
import { ga4Properties, preferredGa4Property } from "../ga4.js";
import {
  preferredSearchConsoleSite,
  searchConsoleSites,
} from "../search-console.js";
import { z } from "zod";

export default query(
  { input: z.strictObject({ domain, brandTerms: keywords.optional() }) },
  async (input, ctx: { tools: Pick<SeoContext["tools"], "warehouse"> }) => {
    const warehouse = ctx.tools.warehouse;
    const [sites, properties] = await Promise.all([
      searchConsoleSites(warehouse),
      ga4Properties(warehouse),
    ]);
    const ga4 = new Map(
      properties.map(({ property, label }) => [property, label]),
    );
    return {
      sites: [
        ...new Set(
          sites
            .map(({ site }) => site)
            .filter((site) => matchesSite(input.domain, site)),
        ),
      ],
      properties: [...ga4].map(([value, label]) => ({
        value,
        label: `${label} (${value})`,
      })),
      suggestedSite:
        preferredSearchConsoleSite(sites, input.domain)?.site ?? "",
      suggestedProperty:
        preferredGa4Property(properties, input.domain, "auto", input.brandTerms)
          ?.property ?? "",
    };
  },
);
