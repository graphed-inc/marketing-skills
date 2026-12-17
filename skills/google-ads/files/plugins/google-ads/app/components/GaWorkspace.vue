<script setup lang="ts">
import { watch } from "vue";
import { sections, type Section } from "../../ui-shared";
defineProps<{ section: { id: Section; label: string } }>();
const router = useRouter();
const setup = useGaQuery("setup");
const setupState = useQueryState(setup);
watch(
  setupState,
  (saved) => {
    if (saved.state === "success" && saved.data.step !== "done")
      void router.replace("/google-ads/setup");
  },
  { immediate: true },
);
</script>
<template>
  <div class="min-w-0 space-y-7">
    <GPageHeader
      :title="section.label"
      :description="
        section.id === 'overview'
          ? 'Review search spend and move proven terms from Testing to Winners.'
          : undefined
      "
    >
      <template v-if="section.id === 'overview'" #actions>
        <GaReviewRunner
          v-if="
            setupState.state === 'success' && setupState.data.step === 'done'
          "
          :ai-available="Boolean(setupState.data.config.productContext)"
        />
      </template>
    </GPageHeader>
    <nav
      aria-label="Google Ads sections"
      class="flex flex-wrap gap-1 border-b border-ink/10 pb-2"
    >
      <NuxtLink
        v-for="item in sections"
        :key="item.id"
        :to="item.id === 'overview' ? '/google-ads' : '/google-ads/' + item.id"
        :aria-current="section.id === item.id ? 'page' : undefined"
        class="rounded-md px-3 py-2 text-sm transition-colors hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-ember"
        :class="
          section.id === item.id
            ? 'bg-ink/5 font-semibold text-highlighted'
            : 'text-muted'
        "
      >
        {{ item.label }}
      </NuxtLink>
    </nav>
    <Query :query="setup">
      <template #loading>
        <GaOverviewSkeleton v-if="section.id === 'overview'" />
        <GFrame v-else inner-class="p-4 sm:p-6">
          <SkeletonText :lines="4" label="Opening Google Ads" />
        </GFrame>
      </template>
      <template #default="{ data }">
        <template v-if="data.step === 'done'">
          <GaOverview
            v-if="section.id === 'overview'"
            :warehouse-schema="data.config.warehouseSchema"
          />
          <GaProposals v-else-if="section.id === 'proposals'" />
          <GaSearchTerms
            v-else-if="section.id === 'search-terms'"
            :warehouse-schema="data.config.warehouseSchema"
          />
          <GaHistory v-else-if="section.id === 'history'" />
          <GaUsage v-else-if="section.id === 'usage'" />
          <GaSettings
            v-else
            :config="data.config"
            @saved="setup.refetch().catch(() => undefined)"
          />
        </template>
        <GEmptyState v-else title="Finish setting up Google Ads">
          <UButton to="/google-ads/setup">Open setup</UButton>
        </GEmptyState>
      </template>
    </Query>
  </div>
</template>
