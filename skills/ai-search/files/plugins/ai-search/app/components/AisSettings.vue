<script setup lang="ts">
import { engine } from "../../inputs";
import { useAisQuery } from "../composables/useAisQuery";

const project = useAisQuery("project");
const groups = [
  { title: "Site and market", fields: ["h-8", "h-8", "h-8"], fullWidth: [0] },
  {
    title: "Brand profile",
    fields: [
      "h-8",
      "h-14",
      "h-[4.5rem]",
      "h-[4.5rem]",
      "h-[4.5rem]",
      "h-[4.5rem]",
    ],
    fullWidth: [2, 3],
  },
  { title: "Data sources", fields: ["h-8", "h-8"], fullWidth: [] },
];
</script>

<template>
  <Query :query="project">
    <template #loading>
      <div
        class="max-w-4xl space-y-5"
        role="status"
        aria-label="Loading settings"
        aria-busy="true"
      >
        <GFrame
          v-for="group in groups"
          :key="group.title"
          inner-class="space-y-4 p-4 sm:p-6"
        >
          <h2 class="font-semibold">{{ group.title }}</h2>
          <div class="grid gap-4 sm:grid-cols-2">
            <div
              v-for="(height, index) in group.fields"
              :key="index"
              class="space-y-2"
              :class="{ 'sm:col-span-2': group.fullWidth.includes(index) }"
            >
              <Skeleton decorative class="h-4 w-24" />
              <Skeleton decorative class="w-full" :class="height" />
            </div>
          </div>
        </GFrame>
        <GFrame inner-class="space-y-5 p-4 sm:p-6">
          <h2 class="font-semibold">Checks and budget</h2>
          <div class="space-y-3">
            <Skeleton decorative class="h-4 w-20" />
            <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Skeleton
                v-for="key in engine.options"
                :key="key"
                decorative
                class="h-10 w-full"
              />
            </div>
          </div>
          <div v-for="field in 2" :key="field" class="space-y-2">
            <Skeleton decorative class="h-4 w-24" />
            <Skeleton decorative class="h-9 w-full sm:max-w-64" />
          </div>
          <SkeletonText :lines="2" decorative />
        </GFrame>
        <Skeleton decorative class="h-9 w-28" />
      </div>
    </template>
    <template #default="{ data }">
      <AisSettingsForm :key="data.id" :project="data" />
    </template>
  </Query>
</template>
