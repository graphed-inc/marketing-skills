import { computed, ref } from "vue";
import { useQuery, useQueryState } from "#imports";
import { z } from "zod";

export function useSeoRankings(projectId: () => string | undefined) {
  const summary = useQuery(
    "seo-research/queries/rank-summary",
    () => {
      const id = projectId();
      return id ? { projectId: id } : undefined;
    },
    z.array(
      z.object({
        keyword: z.string(),
        position: z.number().nullable(),
        url: z.string().nullable(),
        change: z.number().nullable(),
        status: z.string(),
      }),
    ),
    { awaitInitial: false },
  );
  const result = useQueryState(summary);
  const choice = ref<{ projectId: string | undefined; keyword: string }>();
  const selected = computed({
    get() {
      if (result.value.state !== "success") return "";
      const current = choice.value;
      const rows = result.value.data;
      return current &&
        current.projectId === projectId() &&
        rows.some(({ keyword }) => keyword === current.keyword)
        ? current.keyword
        : (rows[0]?.keyword ?? "");
    },
    set(keyword: string) {
      choice.value = { projectId: projectId(), keyword };
    },
  });
  const history = useQuery(
    "seo-research/queries/rank-history",
    () => {
      const id = projectId();
      const keyword = selected.value;
      return id && keyword ? { projectId: id, keyword } : undefined;
    },
    z.array(
      z.object({
        day: z.string(),
        position: z.number().nullable(),
        serp: z.array(
          z.object({
            url: z.string(),
            domain: z.string(),
            position: z.number(),
          }),
        ),
        competitors: z.record(z.string(), z.number().nullable()),
      }),
    ),
    { awaitInitial: false },
  );
  return { summary, selected, history };
}

export type SeoRankingsQueries = ReturnType<typeof useSeoRankings>;
