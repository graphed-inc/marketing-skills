<script setup lang="ts">
import { sections } from "../../../ui-shared";
definePageMeta({
  layout: false,
  validate: (route) =>
    sections.some(({ id }) => id === (route.params.section || "overview")),
});
const route = useRoute();
const section = computed(
  () => sections.find(({ id }) => id === route.params.section) ?? sections[0],
);
</script>

<template>
  <NuxtLayout name="dashboard" title="Google Ads">
    <ClientOnly>
      <GaWorkspace :section="section" />
      <template #fallback><p role="status">Opening Google Ads…</p></template>
    </ClientOnly>
  </NuxtLayout>
</template>
