import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { historyInput, pageInput, type AiSearchContext } from "../inputs.js";
import { readSamples } from "../history.js";
import { citationReport } from "../metrics.js";
import { getProject } from "../projects.js";

export default query(
  {
    input: historyInput.extend({
      ...pageInput,
      domain: z.string().max(253).optional(),
    }),
  },
  async (input, ctx: AiSearchContext) => {
    const [project, rows] = await Promise.all([
      getProject(ctx.sql, ctx.settings, input.projectId),
      readSamples(ctx.sql, input),
    ]);
    const { answers, domains, urls, yourPages, outreach } = citationReport(
      project,
      rows,
    );
    const matches = (row: { domain: string }) =>
      input.domain === undefined || row.domain === input.domain;
    const page = <T>(items: T[]) =>
      items.slice(input.offset, input.offset + input.limit);
    return {
      answers,
      domains: page(domains.filter(matches)),
      urls: page(urls.filter(matches)),
      yourPages: page(yourPages.filter(matches)),
      outreach: page(outreach.filter(matches)),
    };
  },
);
