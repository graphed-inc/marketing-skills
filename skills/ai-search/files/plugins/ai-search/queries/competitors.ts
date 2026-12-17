import { query } from "@graphed/cloud-sdk";
import { historyInput, type AiSearchContext } from "../inputs.js";
import { readSamples } from "../history.js";
import { score } from "../metrics.js";
import { getProject } from "../projects.js";

export default query(
  { input: historyInput },
  async (input, ctx: AiSearchContext) => {
    const [project, samples] = await Promise.all([
      getProject(ctx.sql, ctx.settings, input.projectId),
      readSamples(ctx.sql, input),
    ]);
    const others = new Map<string, { brand: string; answers: number }>();
    for (const sample of samples) {
      for (const brand of sample.others) {
        const key = brand.toLowerCase();
        const entry = others.get(key) ?? { brand, answers: 0 };
        entry.answers++;
        others.set(key, entry);
      }
    }
    return {
      brands: score(project, samples),
      discovered: [...others.values()]
        .sort((a, b) => b.answers - a.answers || a.brand.localeCompare(b.brand))
        .slice(0, 50),
    };
  },
);
