<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { obQuerySchemas, type ObCampaign } from "../composables/useObQuery";
defineProps<{ campaigns: ObCampaign[] }>();
const campaignId = ref("");
const page = ref(0);
watch(campaignId, () => {
  page.value = 0;
});
const sends = useObQuery(
  "sends",
  obQuerySchemas.sends,
  computed(() => ({
    page: page.value,
    ...(campaignId.value ? { campaignId: campaignId.value } : {}),
  })),
);
const date = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});
const dateLabel = (value: string) =>
  Number.isNaN(Date.parse(value)) ? "—" : date.format(new Date(value));
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-ink/65">
      Delivery attempts and provider responses. Times are in UTC.
    </p>
    <ObCampaignSelect
      v-model="campaignId"
      all
      :campaigns="campaigns"
      class="max-w-64"
    />
    <Query :query="sends">
      <template #loading>
        <ObTableSkeleton
          :columns="5"
          label="Loading delivery audit"
          class="[&_table]:min-w-[45rem]"
          :row-height="72"
        />
      </template>
      <template #default="{ data, refreshing }">
        <GFrame :aria-busy="refreshing" inner-class="overflow-hidden">
          <div class="overflow-x-auto">
            <table class="w-full min-w-[45rem] text-left text-sm">
              <thead class="border-b border-ink/10 bg-ink/2 text-ink/65">
                <tr>
                  <th
                    v-for="label in [
                      'Recipient and subject',
                      'Attempt',
                      'Status',
                      'Instantly HTTP',
                      'Created',
                    ]"
                    :key="label"
                    scope="col"
                    class="px-4 py-3 font-medium"
                  >
                    {{ label }}
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-ink/10">
                <tr v-for="row in data" :key="row.attemptKey">
                  <th scope="row" class="px-4 py-4 font-normal">
                    <p class="font-semibold">{{ row.subject }}</p>
                    <p class="text-ink/65">{{ row.recipient }}</p>
                  </th>
                  <td class="px-4 py-4 text-xs">{{ row.attemptKey }}</td>
                  <td class="px-4 py-4">
                    <GPill :tone="row.state === 'sent' ? 'success' : 'ember'">
                      {{ row.state === "reserved" ? "Unverified" : row.state }}
                    </GPill>
                    <p v-if="row.reason" class="mt-1 text-xs text-ink/65">
                      {{ row.reason }}
                    </p>
                  </td>
                  <td class="px-4 py-4 tabular-nums">
                    {{ row.responseStatus ?? "—" }}
                  </td>
                  <td class="px-4 py-4 text-xs">
                    {{ dateLabel(row.createdAt) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div
            v-if="page || data.length === 50"
            class="flex justify-between border-t border-ink/10 p-3"
          >
            <UButton variant="ghost" :disabled="page === 0" @click="page--">
              Previous
            </UButton>
            <UButton
              variant="ghost"
              :disabled="data.length !== 50"
              @click="page++"
            >
              Next
            </UButton>
          </div>
        </GFrame>
      </template>
      <template #empty>
        <GEmptyState
          title="No delivery attempts"
          :description="
            page > 0
              ? 'There are no more attempts on this page.'
              : 'Review approved replies in Unibox to send them and see their delivery status here.'
          "
        >
          <UButton v-if="page > 0" variant="outline" @click="page--"
            >
Previous page
</UButton
          >
          <UButton v-else variant="outline" to="/outbound/unibox"
            >
Open Unibox
</UButton
          >
        </GEmptyState>
      </template>
    </Query>
  </div>
</template>
