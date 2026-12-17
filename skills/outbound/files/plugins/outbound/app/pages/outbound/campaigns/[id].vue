<script setup lang="ts">
import { sections } from "../../../../domain-shared";

definePageMeta({ layout: false });
const route = useRoute();
const id = computed(() =>
  typeof route.params.id === "string" ? route.params.id : "",
);
</script>

<template>
  <NuxtLayout name="dashboard" title="Outbound">
    <ClientOnly>
      <ObWorkspace :section="sections[0]" :campaign-id="id" />
      <template #fallback>
        <ObWorkspaceSkeleton section="campaigns" detail />
      </template>
    </ClientOnly>
  </NuxtLayout>
</template>
