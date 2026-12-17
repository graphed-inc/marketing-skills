<script setup lang="ts">
import type { ObCampaign } from "../composables/useObQuery";

defineProps<{ campaigns: ObCampaign[]; all?: boolean }>();
const model = defineModel<string>({ required: true });
</script>

<template>
  <label class="flex min-w-0 flex-col gap-1 text-sm font-medium">
    Campaign
    <select
      v-model="model"
      class="h-9 min-w-0 max-w-full rounded-lg border border-ink/15 bg-paper px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-ember"
    >
      <option v-if="all" value="">All campaigns</option>
      <option v-else disabled value="">Choose a campaign</option>
      <option
        v-for="campaign in campaigns"
        :key="campaign.id"
        :value="campaign.id"
      >
        {{ campaign.name }}
      </option>
    </select>
  </label>
</template>
