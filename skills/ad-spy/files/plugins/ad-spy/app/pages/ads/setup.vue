<script setup lang="ts">
definePageMeta({ layout: false });
</script>

<template>
  <ClientOnly>
    <AsSetup />
    <template #fallback>
      <NuxtLayout name="dashboard" title="Ad spy setup">
        <div class="mx-auto max-w-4xl space-y-5">
          <GPageHeader
            title="Ad spy setup"
            description="Choose the competitors to track and build your first creative library."
          />
          <GFrame inner-class="space-y-6 p-4 sm:p-7">
            <SkeletonText :lines="4" label="Loading setup" />
          </GFrame>
        </div>
      </NuxtLayout>
    </template>
  </ClientOnly>
</template>
