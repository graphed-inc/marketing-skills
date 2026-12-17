<script setup lang="ts">
import { watch } from "vue";
import { navigateTo, useQueryState } from "#imports";
import { useAisQuery } from "../composables/useAisQuery";
import { provideAisRun } from "../composables/useAisRun";
import { aisSections, type AisSection } from "../utils/ais-sections";

defineProps<{ section: AisSection }>();
const runs = provideAisRun();
const setup = useAisQuery("setup");
const setupState = useQueryState(setup);
watch(
  () =>
    setupState.value.state === "success"
      ? setupState.value.data.step
      : undefined,
  (step) => {
    if (step) void navigateTo("/ai-search/setup", { replace: true });
  },
  { immediate: true },
);
</script>

<template>
  <NuxtLayout name="dashboard" title="AI Search">
    <Query :query="setup">
      <template #loading>
        <SkeletonText :lines="2" label="Opening AI Search" />
      </template>
      <template #default="{ data }">
        <div v-if="data.step === null" class="min-w-0 space-y-6">
          <nav
            aria-label="AI Search sections"
            class="grid grid-cols-4 gap-x-1 gap-y-0.5 border-b border-ink/10 sm:flex sm:flex-wrap"
          >
            <NuxtLink
              v-for="item in aisSections"
              :key="item.id"
              :to="
                item.id === 'overview' ? '/ai-search' : `/ai-search/${item.id}`
              "
              :aria-current="section.id === item.id ? 'page' : undefined"
              class="border-b-2 px-1 py-2.5 text-center text-sm font-medium hover:text-ink sm:px-3 sm:py-3"
              :class="
                section.id === item.id
                  ? 'border-ember text-highlighted'
                  : 'border-transparent text-muted'
              "
            >
              {{ item.label }}
            </NuxtLink>
          </nav>
          <GPageHeader
            v-if="section.id !== 'overview'"
            :title="section.label"
            :description="section.description"
          />
          <UAlert
            v-if="runs.state.error"
            color="error"
            :title="runs.state.error"
          />
          <GFrame
            v-if="runs.state.busy && section.id !== 'overview'"
            inner-class="p-4"
          >
            <RunProgress
              :message="runs.state.message"
              :cancellable="Boolean(runs.handle.value)"
              :cancelling="runs.state.cancelling"
              @cancel="runs.cancel"
            />
          </GFrame>
          <AisOverview v-if="section.id === 'overview'" />
          <AisPlan v-else-if="section.id === 'plan'" />
          <AisPrompts v-else-if="section.id === 'prompts'" />
          <AisSettings v-else-if="section.id === 'settings'" />
          <AisReports v-else :key="section.id" :section="section.id" />
        </div>
        <UButton v-else to="/ai-search/setup">Continue setup</UButton>
      </template>
    </Query>
  </NuxtLayout>
</template>
