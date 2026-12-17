import { computed, ref, watch } from "vue";
import { useRoute } from "#imports";
import { useAsQuery } from "./useAsQuery";

export function useAsLibrary() {
  const route = useRoute();
  const competitor = ref(
    typeof route.query.competitor === "string" ? route.query.competitor : "",
  );
  watch(
    () => route.query.competitor,
    (domain) => {
      competitor.value = typeof domain === "string" ? domain : "";
    },
  );
  const selectedPlatform = ref("");
  const status = ref("");
  const hookType = ref("");
  const angle = ref("");
  const search = ref("");
  const searchTerm = ref("");
  const offset = ref(0);
  const limit = 12;
  watch(search, (value, _prior, onCleanup) => {
    const timer = setTimeout(() => {
      searchTerm.value = value.trim();
    }, 250);
    onCleanup(() => clearTimeout(timer));
  });
  watch(
    [competitor, selectedPlatform, status, hookType, angle, searchTerm],
    () => {
      offset.value = 0;
    },
    { flush: "sync" },
  );
  const library = useAsQuery("ads", () => ({
    limit,
    offset: offset.value,
    ...(competitor.value ? { competitor: competitor.value } : {}),
    ...(selectedPlatform.value ? { platform: selectedPlatform.value } : {}),
    ...(status.value ? { active: status.value === "active" } : {}),
    ...(hookType.value ? { hookType: hookType.value } : {}),
    ...(angle.value.trim() ? { angle: angle.value.trim() } : {}),
    ...(searchTerm.value ? { search: searchTerm.value } : {}),
  }));
  const summary = useAsQuery("competitors");
  const hasFilters = computed(() =>
    Boolean(
      competitor.value ||
      selectedPlatform.value ||
      status.value ||
      hookType.value ||
      angle.value.trim() ||
      searchTerm.value,
    ),
  );
  function clearFilters() {
    competitor.value = "";
    selectedPlatform.value = "";
    status.value = "";
    hookType.value = "";
    angle.value = "";
    search.value = "";
    searchTerm.value = "";
  }
  return {
    competitor,
    selectedPlatform,
    status,
    hookType,
    angle,
    search,
    offset,
    limit,
    library,
    summary,
    hasFilters,
    clearFilters,
  };
}

export type AsLibraryState = ReturnType<typeof useAsLibrary>;
