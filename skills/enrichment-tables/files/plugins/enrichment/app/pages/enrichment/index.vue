<script setup lang="ts">
definePageMeta({ layout: false });
</script>

<template>
  <NuxtLayout name="dashboard" title="Enrichment">
    <ClientOnly>
      <EnSheets />
      <template #fallback>
        <div class="min-w-0 space-y-6">
          <GPageHeader
            title="Enrichment"
            description="Build a list of people or companies, then fill in the details you need."
          >
            <template #actions>
              <Skeleton class="h-8 w-28" decorative />
              <Skeleton class="h-8 w-24" decorative />
            </template>
          </GPageHeader>
          <GFrame inner-class="overflow-hidden">
            <header
              class="flex flex-wrap items-end justify-between gap-3 border-b border-ink/10 px-5 py-4 sm:px-6"
            >
              <h2 class="font-semibold">Sheets</h2>
              <Skeleton class="h-5 w-48" decorative />
            </header>
            <EnSheetListSkeleton label="Loading Enrichment" />
          </GFrame>
        </div>
      </template>
    </ClientOnly>
  </NuxtLayout>
</template>
