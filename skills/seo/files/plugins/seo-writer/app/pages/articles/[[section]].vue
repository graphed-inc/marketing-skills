<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "#imports";
import { swSections } from "../../utils/sw-data";

definePageMeta({
  layout: false,
  validate: (route) =>
    swSections.some(({ id }) => id === (route.params.section || "queue")),
});

const route = useRoute();
const section = computed(
  () =>
    swSections.find(({ id }) => id === route.params.section) ?? swSections[0],
);
</script>

<template>
  <ClientOnly>
    <SwWorkspace :section="section" />
    <template #fallback>
      <NuxtLayout name="dashboard" title="Articles">
        <div class="mx-auto min-w-0 max-w-7xl space-y-5">
          <SwWorkspaceSkeleton :section="section" />
        </div>
      </NuxtLayout>
    </template>
  </ClientOnly>
</template>
