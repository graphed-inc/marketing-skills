<script setup lang="ts">
definePageMeta({ layout: false });
</script>

<template>
  <ClientOnly>
    <SeoSetup />
    <template #fallback>
      <NuxtLayout name="dashboard" title="SEO setup">
        <GPageHeader title="SEO setup" />
      </NuxtLayout>
    </template>
  </ClientOnly>
</template>
