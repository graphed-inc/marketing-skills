<script setup lang="ts">
definePageMeta({ layout: false });
</script>

<template>
  <NuxtLayout name="dashboard" title="Enrichment / Setup">
    <ClientOnly>
      <EnSetup />
      <template #fallback>
        <div class="mx-auto min-w-0 max-w-3xl space-y-5">
          <GPageHeader
            title="Set up Enrichment"
            description="Build your first sheet and review the cost before running it."
          />
          <GFrame inner-class="space-y-6 p-4 sm:p-7">
            <SkeletonText :lines="4" label="Loading setup" />
          </GFrame>
        </div>
      </template>
    </ClientOnly>
  </NuxtLayout>
</template>
