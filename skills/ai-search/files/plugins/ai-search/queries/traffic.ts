import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { projectInput, type AiSearchContext } from "../inputs.js";
import { readSamples } from "../history.js";
import { matchesDomain } from "../market.js";
import { getProject } from "../projects.js";
import { joinPages, pathOf, readGa4, readSearchConsole } from "../warehouse.js";

export default query(
  {
    input: projectInput.extend({
      days: z.number().int().min(7).max(365).default(28),
    }),
  },
  async (input, ctx: AiSearchContext) => {
    const project = await getProject(ctx.sql, ctx.settings, input.projectId);
    const [ga4, gsc, samples] = await Promise.all([
      readGa4(
        ctx.tools.warehouse,
        project.domain,
        input.days,
        project.ga4Property,
        project.brand,
      ),
      readSearchConsole(
        ctx.tools.warehouse,
        project.domain,
        input.days,
        project.gscSite,
      ),
      readSamples(ctx.sql, input),
    ]);
    const cited = new Map<string, { url: string; answers: number }>();
    for (const { ok, sources } of samples) {
      if (!ok) continue;
      const seen = new Set<string>();
      for (const { url, domain } of sources) {
        const path = matchesDomain(domain, project.domain) ? pathOf(url) : null;
        if (!path || seen.has(path)) continue;
        seen.add(path);
        const page = cited.get(path) ?? { url, answers: 0 };
        page.answers++;
        cited.set(path, page);
      }
    }
    return {
      days: input.days,
      ga4,
      gsc,
      pages: joinPages([...cited.values()], ga4.landing, gsc.pages),
    };
  },
);
