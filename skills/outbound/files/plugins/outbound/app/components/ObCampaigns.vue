<script setup lang="ts">
import { computed } from "vue";
import type { ObCampaign } from "../composables/useObQuery";
import { instantlyStatusLabel } from "../../playbook-shared";

const props = defineProps<{ campaigns: ObCampaign[] }>();
const number = new Intl.NumberFormat("en-US");
const totals = computed(() =>
  props.campaigns.reduce(
    (total, { stats }) => ({
      leads: total.leads + stats.leads,
      sent: total.sent + stats.sent,
      replies: total.replies + stats.replies,
    }),
    { leads: 0, sent: 0, replies: 0 },
  ),
);
</script>

<template>
  <div v-if="campaigns.length" class="space-y-5">
    <div class="grid grid-cols-3 gap-2 sm:gap-4">
      <KpiTile label="Leads" :value="totals.leads" />
      <KpiTile label="Emails sent" :value="totals.sent" />
      <KpiTile label="Replies" :value="totals.replies" />
    </div>
    <GFrame inner-class="overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[48rem] text-left text-sm">
          <thead class="border-b border-ink/10 bg-ink/2 text-ink/65">
            <tr>
              <th scope="col" class="px-4 py-3 font-medium">Campaign</th>
              <th scope="col" class="px-4 py-3 font-medium">Reply mode</th>
              <th
                v-for="label in [
                  'Contacted',
                  'Opens',
                  'Replies',
                  'Bounces',
                  'Opt-outs',
                ]"
                :key="label"
                scope="col"
                class="px-4 py-3 text-right font-medium"
              >
                {{ label }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-ink/10">
            <tr
              v-for="campaign in campaigns"
              :key="campaign.id"
              class="hover:bg-ink/2"
            >
              <th scope="row" class="px-4 py-4 font-normal">
                <NuxtLink
                  rel="noopener noreferrer"
                  class="font-semibold hover:underline"
                  :to="'/outbound/campaigns/' + campaign.id"
                  >
{{ campaign.name }}
</NuxtLink
                >
                <p class="mt-1 text-xs text-ink/65">
                  {{ instantlyStatusLabel(campaign.status)
                  }}{{ campaign.managed ? "" : " · Unmanaged" }}
                </p>
              </th>
              <td class="px-4 py-4">
                <ObModePill
                  v-if="campaign.managed"
                  :mode="campaign.mode"
                /><span v-else class="text-ink/55">Unmanaged</span>
              </td>
              <td
                v-for="(count, index) in [
                  campaign.stats.contacted,
                  campaign.stats.opens,
                  campaign.stats.replies,
                  campaign.stats.bounced,
                  campaign.stats.unsubscribed,
                ]"
                :key="index"
                class="px-4 py-4 text-right tabular-nums"
              >
                {{ number.format(count) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </GFrame>
  </div>
  <GEmptyState
    v-else
    title="No campaigns yet"
    description="Sync Instantly to load your campaign activity."
  />
</template>
