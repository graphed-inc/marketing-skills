import { useGraphed, useQueryState } from "#imports";
import { computed, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import type { BoardSelection, SourceTarget } from "../../inputs";
import { refreshProjection } from "../utils/refreshProjection";
import type { DbJson, useDbQuery } from "./useDbQuery";

type RefreshRequest = {
  action: "refresh-board" | "refresh-sources";
  input: Record<string, DbJson>;
  asOf?: string;
  stale?: boolean;
};

function useDbRefresh(
  request: () => RefreshRequest | undefined,
  refetch: () => Promise<{ asOf?: string } | { status: "missing" } | undefined>,
) {
  const client = useGraphed();
  const key = computed(() => JSON.stringify(request()?.input));
  let disposed = false;
  const running = reactive(new Set<string>());
  const failed = ref<string>();
  let lastAutomatic: string | undefined;
  onUnmounted(() => { disposed = true; });

  async function refresh() {
    const current = request();
    const currentKey = key.value;
    if (!current || !currentKey || running.has(currentKey)) return;
    failed.value = undefined;
    running.add(currentKey);
    try {
      await refreshProjection(
        () => client.call(
          `dashboard/actions/${current.action}`,
          { ...current.input, ...(current.asOf && { asOf: current.asOf }) },
        ),
        async () => {
          const data = await refetch();
          return data && "asOf" in data ? data.asOf : undefined;
        },
        () => !disposed && key.value === currentKey,
      );
    } catch {
      failed.value = currentKey;
    } finally {
      running.delete(currentKey);
    }
  }

  const ready = ref(false);
  if (import.meta.client) {
    let frame = 0;
    onMounted(() => {
      // Let the hydrated snapshot paint before starting a background action.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          ready.value = true;
        });
      });
    });
    onUnmounted(() => cancelAnimationFrame(frame));
    watch(
      () => {
        const current = request();
        if (ready.value && current?.stale)
          return JSON.stringify([key.value, current.asOf]);
      },
      (staleKey) => {
        if (!staleKey || staleKey === lastAutomatic) return;
        lastAutomatic = staleKey;
        void refresh();
      },
    );
  }

  return {
    refresh,
    pending: computed(() => running.has(key.value ?? "")),
    refreshFailed: computed(
      () => failed.value !== undefined && failed.value === key.value,
    ),
  };
}

export function useDbBoardRefresh(
  query: ReturnType<typeof useDbQuery<"board">>,
  selection: () => BoardSelection | undefined,
) {
  const state = useQueryState(query);
  return useDbRefresh(() => {
    const current = state.value;
    const board = selection();
    if (
      !board ||
      current.state !== "success" ||
      current.data.status === "missing"
    )
      return;
    const { asOf, stale, start, end } = current.data;
    return {
      action: "refresh-board",
      input: { selection: { ...board, start, end } },
      asOf,
      stale,
    };
  }, query.refetch);
}

export function useDbSourceRefresh<K extends "sources" | "columns">(
  query: ReturnType<typeof useDbQuery<K>>,
  target: () => SourceTarget,
) {
  const state = useQueryState(query);
  return useDbRefresh(() => {
    const current = state.value;
    if (current.state !== "success") return;
    const { asOf, stale } = current.data;
    return {
      action: "refresh-sources",
      input: { target: target() },
      asOf,
      stale,
    };
  }, query.refetch);
}
