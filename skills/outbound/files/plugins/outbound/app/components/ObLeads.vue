<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { obQuerySchemas, type ObCampaign } from "../composables/useObQuery";
defineProps<{ campaigns: ObCampaign[] }>();
const route = useRoute();
const campaignId = ref(
  typeof route.query.campaign === "string" ? route.query.campaign : "",
);
const search = ref("");
const page = ref(0);
watch([campaignId, search], () => {
  page.value = 0;
});
const leads = useObQuery(
  "leads",
  obQuerySchemas.leads,
  computed(() => ({
    search: search.value,
    page: page.value,
    ...(campaignId.value ? { campaignId: campaignId.value } : {}),
  })),
);
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-ink/65">
      Leads associated with campaign mail synced from Instantly.
    </p>
    <div class="flex flex-wrap items-end gap-3">
      <UFormField label="Search leads" class="w-full sm:max-w-64">
        <UInput
          v-model="search"
          icon="i-lucide-search"
          placeholder="Email, name or company"
          class="w-full"
        />
      </UFormField>
      <ObCampaignSelect
        v-model="campaignId"
        all
        :campaigns="campaigns"
        class="max-w-60"
      />
    </div>
    <Query :query="leads">
      <template #loading>
        <ObTableSkeleton
          :columns="4"
          label="Loading leads"
          class="[&_table]:min-w-[42rem]"
          :row-height="64"
        />
      </template>
      <template #default="{ data, refreshing }">
        <GFrame
          v-if="data.rows.length"
          :aria-busy="refreshing"
          inner-class="overflow-hidden"
        >
          <div class="overflow-x-auto">
            <table class="w-full min-w-[42rem] text-left text-sm">
              <thead class="border-b border-ink/10 bg-ink/2 text-ink/65">
                <tr>
                  <th
                    v-for="label in [
                      'Lead',
                      'Company',
                      'Campaign',
                      'Suppression',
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
                <tr v-for="lead in data.rows" :key="lead.id">
                  <th scope="row" class="px-4 py-3 font-normal">
                    <p
                      v-if="lead.firstName || lead.lastName"
                      class="font-semibold"
                    >
                      {{ lead.firstName }} {{ lead.lastName }}
                    </p>
                    <p class="text-ink/65">{{ lead.email }}</p>
                  </th>
                  <td class="px-4 py-3">{{ lead.companyName || "—" }}</td>
                  <td class="px-4 py-3">
                    {{
                      campaigns.find(({ id }) => id === lead.campaignId)
                        ?.name ?? lead.campaignId
                    }}
                  </td>
                  <td class="px-4 py-3">
                    <GPill v-if="lead.guard" tone="ember">
{{
                      lead.guard
                    }}
</GPill
                    ><span v-else>—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div
            v-if="page || data.hasMore"
            class="flex flex-wrap items-center justify-between gap-2 border-t border-ink/10 p-3"
          >
            <UButton variant="ghost" :disabled="page === 0" @click="page--">
              Previous
            </UButton>
            <span class="text-sm text-ink/65">Page {{ page + 1 }}</span>
            <UButton variant="ghost" :disabled="!data.hasMore" @click="page++">
              Next
            </UButton>
          </div>
        </GFrame>
        <GEmptyState
          v-else
          title="No matching leads"
          :description="
            search || campaignId
              ? 'Adjust your filters to find more leads.'
              : 'Sync Instantly from Campaigns to load leads from recent mail.'
          "
        >
          <UButton v-if="page > 0" variant="outline" @click="page--"
            >
Previous page
</UButton
          >
          <UButton
            v-else-if="!search && !campaignId"
            variant="outline"
            to="/outbound"
            >
Open Campaigns
</UButton
          >
        </GEmptyState>
      </template>
    </Query>
  </div>
</template>
