<script setup lang="ts">
import type { Campaign, Overview } from "../../domain-shared";
import { platformExplanation } from "../../settings-shared";
defineProps<{ warehouseSchema: string }>();
const overview = useGaQuery("overview");
const money = useFormat();
const overviewState = useQueryState(overview);
const totals = computed(() =>
  overviewState.value.state === "success"
    ? sumScoreboard(overviewState.value.data.scoreboard)
    : undefined,
);

function sumScoreboard(rows: Campaign[]) {
  return rows.reduce(
    (sum, row) => ({
      spend: sum.spend + row.spend,
      conversions: sum.conversions + row.conversions,
      impressions: sum.impressions + row.impressions,
    }),
    { spend: 0, conversions: 0, impressions: 0 },
  );
}

function series(trend: Overview["trend"]) {
  return [
    {
      name: "Spend",
      values: trend.map(({ spend }) => spend),
      type: "area" as const,
    },
    {
      name: "Conversions",
      values: trend.map(({ conversions }) => conversions),
      type: "bar" as const,
      axis: 1 as const,
    },
  ];
}
</script>
<template>
  <div class="space-y-6">
    <div
      class="flex flex-wrap items-center gap-3 rounded-xl border border-ember/20 bg-ember/5 p-4"
    >
      <GPill tone="ember">Writes off</GPill>
      <p class="text-sm text-muted">{{ platformExplanation }}</p>
    </div>
    <Query
      :query="overview"
      :is-empty="
        (data) =>
          !data.scoreboard.length && !data.trend.length && !data.health.length
      "
    >
      <template #loading><GaOverviewSkeleton /></template>
      <template #empty>
        <GEmptyState
          v-if="!warehouseSchema"
          title="Choose a Google Ads warehouse source"
        >
          <UButton to="/google-ads/settings">Open settings</UButton>
        </GEmptyState>
        <GEmptyState
          v-else
          title="No campaign metrics available yet"
          description="Check that the selected warehouse source has synced campaign statistics, then retry."
        >
          <UButton
            variant="outline"
            @click="overview.refetch().catch(() => undefined)"
          >
            Retry
          </UButton>
          <UButton to="/google-ads/settings" variant="outline">
            Open settings
          </UButton>
        </GEmptyState>
      </template>
      <template #default="{ data, refreshing }">
        <div class="space-y-6" :aria-busy="refreshing">
          <UAlert
            v-if="data.lagHours === null || data.lagHours > 12"
            color="warning"
            title="Waiting for fresh warehouse data"
            description="The review withholds changes when campaign data is missing or stale."
          />
          <div v-if="totals && data.scoreboard.length" class="space-y-2">
            <p
              v-if="data.start && data.end"
              class="text-sm tabular-nums text-muted"
            >
              {{ data.start }} to {{ data.end }}
            </p>
            <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <KpiTile label="Spend" :value="totals.spend" format="currency" />
              <KpiTile label="Conversions" :value="totals.conversions" />
              <KpiTile
                label="Cost per conversion"
                :value="
                  totals.conversions ? totals.spend / totals.conversions : null
                "
                format="currency"
              />
              <KpiTile label="Impressions" :value="totals.impressions" />
            </div>
          </div>
          <GFrame inner-class="min-w-0 space-y-2 p-4 sm:p-6">
            <h2 class="text-lg font-semibold">Spend and conversions</h2>
            <TrendChart
              v-if="data.trend.length"
              label="Spend and conversions over time"
              :labels="data.trend.map(({ day }) => day.slice(5))"
              :series="series(data.trend)"
              :axis-formats="['currency', 'number']"
            />
            <p v-else class="text-muted">No campaign metrics have synced.</p>
          </GFrame>
          <GFrame inner-class="space-y-4 p-4 sm:p-6">
            <h2 class="text-lg font-semibold">Campaign health</h2>
            <ul class="divide-y divide-ink/10">
              <li
                v-for="entry in data.health"
                :key="entry.campaignId"
                class="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <div class="min-w-0">
                  <p class="break-words font-medium">{{ entry.name }}</p>
                  <p
                    v-if="entry.status !== 'no data'"
                    class="text-sm text-muted"
                  >
                    {{ money.number(entry.recent) }} recent daily impressions ·
                    {{ money.number(entry.baseline) }} baseline
                  </p>
                </div>
                <GPill :tone="entry.status === 'healthy' ? 'success' : 'ember'">
                  {{ entry.status }}
                </GPill>
              </li>
            </ul>
            <p v-if="!data.health.length" class="text-muted">
              Campaign health appears after the warehouse syncs.
            </p>
          </GFrame>
          <GFrame
            v-if="data.scoreboard.length"
            inner-class="space-y-3 p-4 sm:p-6"
          >
            <h2 class="text-lg font-semibold">Campaign scoreboard</h2>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-sm tabular-nums">
                <thead class="text-muted">
                  <tr>
                    <th class="py-2">Campaign</th>
                    <th>Spend</th>
                    <th>Conversions</th>
                    <th>CPA</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-ink/10">
                  <tr v-for="row in data.scoreboard" :key="row.campaignId">
                    <th scope="row" class="py-3 pr-2 font-medium">
                      {{ row.name }}
                    </th>
                    <td class="pr-2">{{ money.currency(row.spend) }}</td>
                    <td>{{ money.number(row.conversions) }}</td>
                    <td>
                      {{ row.cpa === null ? "—" : money.currency(row.cpa) }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </GFrame>
        </div>
      </template>
    </Query>
  </div>
</template>
