<script setup lang="ts">
import { computed, ref } from "vue";
import {
  classifications,
  type Classification,
  type SearchTerm,
} from "../../domain-shared";
defineProps<{ warehouseSchema: string }>();
const search = ref("");
const filter = ref("");
const classification = ref<Classification | "">("");
const campaign = ref<SearchTerm["campaign"] | "">("");
const page = ref(0);
const terms = useGaQuery(
  "search-terms",
  computed(() => ({
    search: filter.value,
    page: page.value,
    ...(classification.value ? { classification: classification.value } : {}),
    ...(campaign.value ? { campaign: campaign.value } : {}),
  })),
);
const fmt = useFormat();
function clearFilters() {
  search.value = "";
  filter.value = "";
  campaign.value = "";
  classification.value = "";
  page.value = 0;
}
</script>
<template>
  <GFrame inner-class="space-y-5 p-4 sm:p-6">
    <form
      class="flex flex-wrap items-end gap-3"
      @submit.prevent="
        filter = search;
        page = 0;
      "
    >
      <UFormField label="Search terms" name="search">
        <UInput
          v-model="search"
          icon="i-lucide-search"
          placeholder="Filter by keyword"
          maxlength="120"
        />
      </UFormField>
      <label class="grid gap-1 text-sm">
        Campaign
        <select
          v-model="campaign"
          class="rounded-md border border-ink/15 bg-default px-3 py-1.5 capitalize"
          @change="page = 0"
        >
          <option value="">All campaigns</option>
          <option
            v-for="role in ['testing', 'winners', 'brand', 'other']"
            :key="role"
            :value="role"
          >
            {{ role }}
          </option>
        </select>
      </label>
      <label class="grid gap-1 text-sm">
        Classification
        <select
          v-model="classification"
          class="rounded-md border border-ink/15 bg-default px-3 py-1.5 capitalize"
          @change="page = 0"
        >
          <option value="">All classifications</option>
          <option v-for="item in classifications" :key="item" :value="item">
            {{ item }}
          </option>
        </select>
      </label>
      <UButton type="submit" variant="outline">Filter</UButton>
    </form>
    <Query :query="terms" :is-empty="(data) => data.rows.length === 0">
      <template #loading>
        <div class="space-y-5">
          <SkeletonTable
            :columns="5"
            :rows="5"
            :widths="['75%', '60%', '65%', '60%', '65%']"
            label="Loading search terms"
          />
          <Skeleton decorative class="ml-auto h-8 w-52" />
        </div>
      </template>
      <template #empty>
        <GEmptyState
          v-if="!warehouseSchema"
          title="Choose a Google Ads warehouse source"
        >
          <UButton to="/google-ads/settings">Open settings</UButton>
        </GEmptyState>
        <GEmptyState v-else-if="page > 0" title="No search terms on this page">
          <UButton variant="outline" @click="page--">Previous page</UButton>
        </GEmptyState>
        <GEmptyState
          v-else-if="filter || campaign || classification"
          title="No search terms match these filters"
        >
          <UButton variant="outline" @click="clearFilters()">
            Clear filters
          </UButton>
        </GEmptyState>
        <GEmptyState
          v-else
          title="No synced search terms found yet"
          description="Check back after your warehouse sync."
        />
      </template>
      <template #default="{ data, refreshing }">
        <div class="space-y-5" :aria-busy="refreshing">
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm tabular-nums">
              <thead class="border-b border-ink/10 text-muted">
                <tr>
                  <th class="py-2">Search term</th>
                  <th>Campaign</th>
                  <th>Classification</th>
                  <th>Spend</th>
                  <th>Conversions</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-ink/10">
                <tr
                  v-for="row in data.rows"
                  :key="`${row.campaignId}:${row.adGroupId}:${row.term}`"
                >
                  <th scope="row" class="min-w-36 py-3 pr-4 font-medium">
                    {{ row.term }}
                  </th>
                  <td class="pr-4 capitalize">{{ row.campaign }}</td>
                  <td class="pr-4">
                    <GPill
                      :tone="
                        row.classification === 'relevant'
                          ? 'success'
                          : row.classification === 'unclassified'
                            ? 'neutral'
                            : 'ember'
                      "
                    >
                      {{ row.classification }}
                    </GPill>
                  </td>
                  <td class="pr-4">{{ fmt.currency(row.spend) }}</td>
                  <td>{{ fmt.number(row.conversions) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="flex items-center justify-end gap-3 text-sm">
            <UButton variant="outline" :disabled="page === 0" @click="page--">
              Previous
            </UButton>
            <span class="text-muted">Page {{ page + 1 }}</span>
            <UButton
              variant="outline"
              :disabled="!data.hasMore"
              @click="page++"
            >
              Next
            </UButton>
          </div>
        </div>
      </template>
    </Query>
  </GFrame>
</template>
