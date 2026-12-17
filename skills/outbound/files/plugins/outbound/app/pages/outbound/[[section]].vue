<script setup lang="ts">
import { sections } from "../../../domain-shared";

definePageMeta({
  layout: false,
  validate: (route) =>
    sections.some(({ id }) => id === (route.params.section || "campaigns")),
});
const route = useRoute();
const section = computed(
  () => sections.find(({ id }) => id === route.params.section) ?? sections[0],
);
</script>

<template>
  <NuxtLayout name="dashboard" title="Outbound">
    <ClientOnly>
      <ObWorkspace :section="section" />
      <template #fallback>
        <ObWorkspaceSkeleton :section="section.id" />
      </template>
    </ClientOnly>
  </NuxtLayout>
</template>
