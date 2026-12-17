<script setup lang="ts">
import { computed, watch } from "vue";
import { navigateTo, useQueryState } from "#imports";
import type { AsGapsState } from "../composables/useAsGaps";
import type { AsLibraryState } from "../composables/useAsLibrary";
import type { useAsQuery } from "../composables/useAsQuery";
import type { AsUsageState } from "../composables/useAsUsage";
import { provideAsRun } from "../composables/useAsRun";
import { adSpySections, type AsSection } from "../utils/as-display";

const { setup } = defineProps<{
  section: AsSection;
  setup: ReturnType<typeof useAsQuery<"setup">>;
  library: AsLibraryState | undefined;
  competitors: {
    report: ReturnType<typeof useAsQuery<"competitors">>;
    estimate: ReturnType<typeof useAsQuery<"estimate">>;
  } | undefined;
  gaps: AsGapsState | undefined;
  usage: AsUsageState | undefined;
}>();
const runs = provideAsRun();
const setupState = useQueryState(setup);
const config = computed(() => {
  const state = setupState.value;
  return state.state === "success" && state.data.step === "done"
    ? state.data.config
    : undefined;
});
watch(
  () =>
    setupState.value.state === "success"
      ? setupState.value.data.step
      : undefined,
  (step) => {
    if (step && step !== "done")
      void navigateTo("/ads/setup", { replace: true });
  },
  { immediate: true },
);
</script>

<template>
  <NuxtLayout name="dashboard" title="Ad spy">
    <div class="mx-auto min-w-0 max-w-7xl space-y-5">
      <nav
        aria-label="Ad spy sections"
        class="grid grid-cols-3 border-b border-ink/10 sm:flex"
      >
        <NuxtLink
          v-for="item in adSpySections"
          :key="item.id"
          :to="item.id === 'library' ? '/ads' : `/ads/${item.id}`"
          :aria-current="section.id === item.id ? 'page' : undefined"
          class="border-b-2 px-2 py-2.5 text-center text-sm font-medium hover:text-ink sm:px-4"
          :class="
            section.id === item.id
              ? 'border-ember text-highlighted'
              : 'border-transparent text-muted'
          "
        >
          {{ item.label }}
        </NuxtLink>
      </nav>
      <GPageHeader :title="section.label" :description="section.description" />
      <UAlert v-if="runs.state.error" color="error" :title="runs.state.error" />
      <GFrame v-if="runs.state.busy" inner-class="p-4">
        <RunProgress
          :message="runs.state.message"
          :cancellable="Boolean(runs.handle.value)"
          :cancelling="runs.state.cancelling"
          @cancel="runs.cancel"
        />
      </GFrame>
      <Query :query="setup">
        <template #loading>
          <AsLibrarySkeleton v-if="section.id === 'library'" filters />
          <GFrame v-else inner-class="p-4">
            <SkeletonText :lines="4" label="Opening Ad spy" />
          </GFrame>
        </template>
        <template #error="{ retry }">
          <AsQueryError title="Couldn’t open Ad spy" @retry="retry()" />
        </template>
        <template #default="{ data }">
          <GEmptyState
            v-if="data.step !== 'done'"
            title="Finish setting up Ad spy"
          >
            <UButton to="/ads/setup">Open setup</UButton>
          </GEmptyState>
        </template>
      </Query>
      <AsLibrary
        v-if="section.id === 'library' && library"
        :state="library"
        :competitors="config?.competitors"
      />
      <AsCompetitors
        v-else-if="competitors && config"
        v-bind="competitors"
        :competitor-count="config.competitors.length"
      />
      <AsGaps v-else-if="gaps && config" :state="gaps" />
      <AsUsage v-else-if="usage && config" :state="usage" />
      <AsSettings v-else-if="section.id === 'settings' && config" :config="config" />
    </div>
  </NuxtLayout>
</template>
