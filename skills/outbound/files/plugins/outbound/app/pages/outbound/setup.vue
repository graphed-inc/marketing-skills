<script setup lang="ts">
definePageMeta({ layout: false });
</script>

<template>
  <NuxtLayout name="dashboard" title="Outbound / Setup">
    <ClientOnly>
      <ObSetup />
      <template #fallback>
        <div class="mx-auto max-w-3xl space-y-5">
          <GPageHeader
            title="Set up Outbound"
            description="Connect Instantly and try your first playbook. Selected campaigns start in Draft replies mode."
          />
          <GFrame inner-class="space-y-6 p-4 sm:p-7">
            <SkeletonText :lines="4" label="Loading setup" />
          </GFrame>
        </div>
      </template>
    </ClientOnly>
  </NuxtLayout>
</template>
