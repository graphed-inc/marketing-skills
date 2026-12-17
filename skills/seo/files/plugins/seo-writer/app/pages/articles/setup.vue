<script setup lang="ts">
definePageMeta({ layout: false });
</script>

<template>
  <ClientOnly>
    <SwSetup />
    <template #fallback>
      <NuxtLayout name="dashboard" title="SEO Writer setup">
        <GPageHeader title="SEO Writer setup" />
      </NuxtLayout>
    </template>
  </ClientOnly>
</template>
