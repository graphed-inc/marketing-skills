import { ref } from "vue";
import { useAsQuery } from "./useAsQuery";

export function useAsUsage() {
  const runId = ref("");
  const offset = ref(0);
  const limit = 15;
  const usage = useAsQuery("usage", () => ({
    days: runId.value ? 365 : 30,
    ...(runId.value ? { runId: runId.value } : {}),
  }));
  const recent = useAsQuery("recent-runs", () => ({
    offset: offset.value,
    limit,
  }));
  return { runId, offset, limit, usage, recent };
}

export type AsUsageState = ReturnType<typeof useAsUsage>;
