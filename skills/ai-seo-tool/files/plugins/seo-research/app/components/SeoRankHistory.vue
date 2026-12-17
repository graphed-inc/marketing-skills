<script setup lang="ts">
import { computed, ref } from "vue";
import { useQueryState } from "#imports";
import type { SeoRankingsQueries } from "../composables/useSeoRankings";

const props = defineProps<{ read: SeoRankingsQueries["history"] }>();
const result = useQueryState(() => props.read);
const history = computed(() =>
  result.value.state === "success" ? result.value.data : [],
);
const selectedDay = ref("");
const snapshot = computed(
  () =>
    history.value.find((row) => row.day === selectedDay.value) ??
    history.value.at(-1),
);
const day = computed({
  get: () => snapshot.value?.day ?? "",
  set: (value: string) => {
    selectedDay.value = value;
  },
});
</script>

<template>
  <GFrame id="rank-history" inner-class="space-y-4 p-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">Rank history</h2>
      <slot name="actions" />
    </div>
    <Query :query="read">
      <template #loading>
        <SkeletonChart label="Loading rank history" />
      </template>
      <template #empty>
        <GEmptyState
          title="No rank checks yet"
          description="Run a check to record the first position."
        />
      </template>
      <template #default="{ data }">
        <TrendChart
          :labels="data.map(({ day }) => day)"
          :series="[
            {
              name: 'Position',
              values: data.map(({ position }) => position),
            },
          ]"
          inverse
        />
      </template>
    </Query>
  </GFrame>
  <template v-if="snapshot">
    <GFrame inner-class="flex flex-wrap items-center justify-between gap-3 p-5">
      <p>Search results on</p>
      <USelect
        v-model="day"
        :items="history.map((row) => row.day).reverse()"
        aria-label="SERP snapshot date"
      />
    </GFrame>
    <SeoTable
      title="SERP snapshot"
      :rows="snapshot.serp"
      :fields="['position', 'domain', 'url']"
    />
    <SeoTable
      v-if="Object.keys(snapshot.competitors).length"
      title="Competitor positions"
      :rows="
        Object.entries(snapshot.competitors).map(([domain, position]) => ({
          domain,
          position,
        }))
      "
    />
  </template>
</template>
