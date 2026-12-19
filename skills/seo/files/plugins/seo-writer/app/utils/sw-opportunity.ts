import { z } from "zod";
import {
  id,
  keyword,
  periodDates,
  searchPeriod,
  sourceSelection,
} from "../../inputs.js";
import { searchDates, searchNumbers } from "./sw-search.js";

const measure = z
  .string()
  .regex(/^\d+(\.\d+)?$/)
  .transform(Number)
  .optional()
  .catch(undefined);
const link = z.object({
  project: id,
  keyword,
  source: z.enum(["list", "shortlist"]).optional().catch(undefined),
  list: id.optional().catch(undefined),
  run: id.optional().catch(undefined),
  position: measure,
  impressions: measure,
  clicks: measure,
  volume: measure,
  kd: measure,
  days: measure,
  through: z.string().optional().catch(undefined),
});

/** Reads a keyword that another page linked to, with the numbers behind it. */
export function readOpportunity(query: object) {
  const parsed = link.safeParse(query);
  if (!parsed.success) return undefined;
  const { project, keyword, source, list, run, ...found } = parsed.data;
  const { position, impressions, clicks, volume, kd, days, through } = found;
  const { data: period } = searchPeriod.safeParse({ days, through });
  const manual = {
    source: "manual" as const,
    keywords: [keyword],
    ...(period ? { searchConsole: period } : {}),
  };
  const saved = sourceSelection.safeParse({
    source: source ?? "manual",
    ...(source === "list" ? { listId: list } : {}),
    ...(source === "shortlist" && run ? { runId: run } : {}),
    keywords: [keyword],
  });
  const count = (value: number) =>
    value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return {
    projectId: project,
    keyword,
    selection: source && saved.success ? saved.data : manual,
    evidence: [
      ...searchNumbers({ position, impressions, clicks }),
      volume === undefined ? "" : `${count(volume)} searches a month`,
      kd === undefined ? "" : `KD ${count(kd)}`,
      period ? searchDates(periodDates(period)) : "",
    ].filter(Boolean),
  };
}
export type Opportunity = NonNullable<ReturnType<typeof readOpportunity>>;
