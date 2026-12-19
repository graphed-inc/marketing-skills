import { useRouter } from "#imports";
import type { RouteLocationRaw } from "vue-router";

export interface ArticleKeyword {
  projectId: string;
  keyword: string;
  source?: "list" | "shortlist";
  listId?: string;
  /** The report a shortlist keyword came from. */
  runId?: string;
  /** Numbers shown with the keyword, so it keeps the reason it was picked. */
  evidence: Partial<
    Record<
      "position" | "impressions" | "clicks" | "volume" | "kd",
      number | null
    >
  >;
  /** The Search Console days the numbers cover. */
  period?: { days: number; through: string };
}

const maxKeywordLength = 200;

/** Links a keyword to Articles. Undefined when the App has no Articles page. */
export function useArticleLink() {
  if (!useRouter().hasRoute("articles-section")) return undefined;
  return ({
    projectId,
    keyword,
    source,
    listId,
    runId,
    evidence,
    period,
  }: ArticleKeyword): RouteLocationRaw | undefined => {
    if (!keyword.trim() || keyword.length > maxKeywordLength) return undefined;
    const measured = Object.entries(evidence).flatMap(([name, value]) =>
      value == null ? [] : [[name, String(value)]],
    );
    return {
      path: "/articles",
      query: {
        project: projectId,
        keyword,
        ...(source ? { source } : {}),
        ...(listId ? { list: listId } : {}),
        ...(runId ? { run: runId } : {}),
        ...Object.fromEntries(measured),
        ...(period
          ? { days: String(period.days), through: period.through }
          : {}),
      },
    };
  };
}
