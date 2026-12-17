<script setup lang="ts">
definePageMeta({ layout: false });
const route = useRoute();
const sheetId = computed(() => String(route.params.id));
</script>

<template>
  <NuxtLayout name="dashboard" title="Enrichment">
    <ClientOnly>
      <EnSpreadsheet :key="sheetId" :sheet-id="sheetId" />
      <template #fallback><EnSpreadsheetSkeleton :page="0" /></template>
    </ClientOnly>
  </NuxtLayout>
</template>
