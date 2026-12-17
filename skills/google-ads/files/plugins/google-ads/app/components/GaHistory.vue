<script setup lang="ts">
const reviews = useGaQuery("reviews");
const mutations = useGaQuery("mutations");
</script>
<template>
  <div class="grid gap-5">
    <GFrame inner-class="space-y-4 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Reviews</h2>
      <Query :query="reviews">
        <template #loading><GaListSkeleton label="Loading reviews" /></template>
        <template #empty>
          <GEmptyState title="No reviews have run">
            <UButton to="/google-ads" variant="outline">Open overview</UButton>
          </GEmptyState>
        </template>
        <template #default="{ data, refreshing }">
          <ul :aria-busy="refreshing" class="divide-y divide-ink/10">
            <li
              v-for="row in data"
              :key="row.id"
              class="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
            >
              <div>
                <p class="font-medium">{{ row.summary }}</p>
                <p class="text-muted">
                  {{
                    row.start && row.end
                      ? row.start + " to " + row.end
                      : "No reporting window"
                  }}
                </p>
              </div>
              <time :datetime="row.createdAt" class="tabular-nums text-muted">
                {{ row.createdAt.slice(0, 10) }}
              </time>
            </li>
          </ul>
        </template>
      </Query>
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Mutations</h2>
      <Query :query="mutations">
        <template #loading>
          <GaListSkeleton label="Loading mutations" compact />
        </template>
        <template #empty>
          <GEmptyState
            title="No Ads changes have been sent through Graphed"
            description="Export approved proposals from Proposals to apply them in Google Ads."
          >
            <UButton to="/google-ads/proposals" variant="outline">
              Open proposals
            </UButton>
          </GEmptyState>
        </template>
        <template #default="{ data, refreshing }">
          <ul :aria-busy="refreshing" class="divide-y divide-ink/10">
            <li v-for="row in data" :key="row.id" class="py-3 text-sm">
              <details>
                <summary>
                  {{ row.kind }} · {{ row.status }} ·
                  {{ row.createdAt.slice(0, 10) }}
                </summary>
                <pre class="mt-2 overflow-x-auto">{{
                  JSON.stringify(
                    { request: row.request, response: row.response },
                    null,
                    2,
                  )
                }}</pre>
              </details>
            </li>
          </ul>
        </template>
      </Query>
    </GFrame>
  </div>
</template>
