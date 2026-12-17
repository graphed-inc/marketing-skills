<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "#imports";
import { aisSections } from "../../utils/ais-sections";

definePageMeta({
  layout: false,
  validate: (route) =>
    aisSections.some(({ id }) => id === (route.params.section || "overview")),
});
const route = useRoute();
const section = computed(
  () =>
    aisSections.find(({ id }) => id === route.params.section) ?? aisSections[0],
);
</script>

<template>
  <ClientOnly>
    <AisWorkspace :section="section" />
    <template #fallback>
      <NuxtLayout name="dashboard" title="AI Search">
        <SkeletonText :lines="2" label="Opening AI Search" />
      </NuxtLayout>
    </template>
  </ClientOnly>
</template>
