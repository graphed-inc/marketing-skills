<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ObCampaign } from "../composables/useObQuery";

const props = defineProps<{ campaigns: ObCampaign[] }>();
const route = useRoute();
const managed = computed(() =>
  props.campaigns.filter(({ managed }) => managed),
);
const campaignId = ref(
  typeof route.query.campaign === "string" ? route.query.campaign : "",
);
watch(
  managed,
  (rows) => {
    if (!rows.some(({ id }) => id === campaignId.value))
      campaignId.value = rows[0]?.id ?? "";
  },
  { immediate: true },
);
const active = computed(() =>
  managed.value.find(({ id }) => id === campaignId.value),
);
</script>

<template>
  <div class="space-y-4">
    <ObCampaignSelect
      v-if="managed.length"
      v-model="campaignId"
      :campaigns="managed"
      class="max-w-72"
    />
    <ObModeBanner v-if="active" :name="active.name" :mode="active.mode" />
    <ObPlaybookEditor v-if="active" :key="active.id" :campaign-id="active.id" />
    <GEmptyState
      v-else
      title="No managed campaigns"
      description="Open Campaigns to review the campaigns synced from Instantly."
    >
      <UButton variant="outline" to="/outbound">Open Campaigns</UButton>
    </GEmptyState>
  </div>
</template>
