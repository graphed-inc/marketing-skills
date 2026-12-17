import { computed, ref, watch } from "vue";
import { useQueryState, useRoute } from "#imports";
import { useAsQuery } from "./useAsQuery";

export function useAsGaps() {
  const route = useRoute();
  const requestedRun = computed(() =>
    typeof route.query.runId === "string" ? route.query.runId : undefined,
  );
  const rebuildNeeds = ref(false);
  const report = useAsQuery("gap-matrix", () => ({
    ...(requestedRun.value ? { runId: requestedRun.value } : {}),
  }));
  const estimate = useAsQuery("estimate", () => ({
    setup: false,
    exa: false,
    rebuildNeeds: rebuildNeeds.value,
  }));
  const reportState = useQueryState(report);
  const selected = ref<{ runId: string; persona: number; need: number }>();
  watch(
    [
      requestedRun,
      () => route.query.persona,
      () => route.query.need,
      () =>
        reportState.value.state === "success"
          ? reportState.value.data.runId
          : undefined,
    ],
    ([, persona, need, runId]) => {
      const state = reportState.value;
      const cell =
        state.state === "success" &&
        state.data.cells.find(
          (item) =>
            String(item.persona) === persona && String(item.need) === need,
        );
      selected.value =
        runId && cell
          ? { runId, persona: cell.persona, need: cell.need }
          : undefined;
    },
    { immediate: true, flush: import.meta.server ? "sync" : "pre" },
  );
  const evidence = useAsQuery("cell", () => selected.value);
  return { requestedRun, rebuildNeeds, report, estimate, selected, evidence };
}

export type AsGapsState = ReturnType<typeof useAsGaps>;
