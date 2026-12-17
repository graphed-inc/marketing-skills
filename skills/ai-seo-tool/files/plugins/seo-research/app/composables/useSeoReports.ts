import { useQuery } from "#imports";
import { z } from "zod";
import { savedReport } from "../utils/seo-data";

export type SeoResearchKind =
  | "keyword-research"
  | "keyword-gap"
  | "backlinks"
  | "link-gap"
  | "serp-check"
  | "site-audit"
  | "local-grid";

export function useSeoReports(
  kind: SeoResearchKind,
  projectId: () => string | undefined,
) {
  const query = kind === "site-audit" ? "audit-history" : "reports";
  return useQuery(
    `seo-research/queries/${query}`,
    () => {
      const id = projectId();
      return id
        ? { projectId: id, ...(query === "reports" ? { kind } : {}), limit: 10 }
        : undefined;
    },
    z.array(savedReport),
    { awaitInitial: false },
  );
}

export type SeoReportsQuery = ReturnType<typeof useSeoReports>;

export function useSeoKeywordGapCounts(
  input: () => { projectId: string; minVolume: number } | undefined,
) {
  return useQuery(
    "seo-research/queries/keyword-gap-counts",
    input,
    z.record(z.string(), z.number().int().nonnegative()),
    { awaitInitial: false },
  );
}

export type SeoKeywordGapCountsQuery = ReturnType<
  typeof useSeoKeywordGapCounts
>;
