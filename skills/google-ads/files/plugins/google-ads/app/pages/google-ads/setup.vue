<script setup lang="ts">
definePageMeta({ layout: false });
</script>

<template>
  <NuxtLayout name="dashboard" title="Google Ads / Setup">
    <ClientOnly>
      <GaSetup />
      <template #fallback
        >
<p role="status">Opening Google Ads setup…</p>
</template
      >
    </ClientOnly>
  </NuxtLayout>
</template>
