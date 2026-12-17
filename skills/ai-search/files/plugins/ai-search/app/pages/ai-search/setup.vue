<script setup lang="ts">
definePageMeta({ layout: false });
</script>

<template>
  <ClientOnly>
    <AisSetup />
    <template #fallback>
      <NuxtLayout name="dashboard" title="AI Search setup">
        <GPageHeader title="AI Search setup" />
      </NuxtLayout>
    </template>
  </ClientOnly>
</template>
