<script setup lang="ts">
import { reactive, ref } from "vue";
import { useQuery, useMutation } from "#imports";
import {
  dashboardSchema,
  goalSchema,
  goalResultSchema,
} from "../../../shared/dashboard";
const period = ref<{
  preset: "7d" | "30d" | "90d" | "12m" | "custom";
  start?: string;
  end?: string;
}>({ preset: "30d" });
const dashboard = useQuery(
  "queries/dashboard",
  () => ({ ...period.value }),
  dashboardSchema,
  { awaitInitial: false },
);
const goal = useMutation<{ message: string }, { name: string; target: number }>(
  "actions/set-goal",
  goalResultSchema,
);
const state = reactive({ name: "", target: 60000 });
async function saveGoal() {
  try {
    await goal.mutate({ ...state });
  } catch {
    /* Mutation exposes the error below. */
  }
}
</script>
<template>
  <div class="space-y-8">
    <GPageHeader
      title="Growth overview"
      description="See what’s working. Make your next move."
    >
      <template #actions><PeriodPicker v-model="period" /></template>
    </GPageHeader>
    <Query :query="dashboard" show-previous>
      <template #loading><DashboardLoading /></template>
      <template #error="{ retry }">
        <p role="alert" class="text-ember-ink">
          Couldn’t load the dashboard.
          <button class="underline" @click="retry()">Try again</button>
        </p>
      </template>
      <template #default="{ data }">
        <div class="grid gap-4 sm:grid-cols-3">
          <KpiTile
            label="Revenue"
            :value="data.revenue"
            format="currency"
            :delta="0.184"
            :sparkline="data.revenueTrend"
          />
          <KpiTile
            label="Sessions"
            :value="data.sessions"
            :delta="0.126"
            :sparkline="data.sessionsTrend"
          />
          <KpiTile
            label="Conversion rate"
            :value="data.conversion"
            format="percent"
            :delta="-0.021"
            :sparkline="[3.8, 4.1, 4, 3.9, 4.2, 3.8]"
          />
        </div>
        <GFrame inner-class="p-4 sm:p-6">
          <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="text-lg font-semibold tracking-tight">
                Revenue &amp; sessions
              </h2>
              <p class="mt-1 text-sm text-ink/45">
                A clearer picture of your momentum
              </p>
            </div>
            <GPill tone="ember">
              {{
                period.preset === "custom"
                  ? `${period.start} – ${period.end}`
                  : `Last ${period.preset}`
              }}
            </GPill>
          </div>
          <TrendChart
            :labels="data.labels"
            :series="[
              {
                name: 'Revenue',
                values: data.revenueTrend,
                type: 'bar',
              },
              { name: 'Sessions', values: data.sessionsTrend, axis: 1 },
            ]"
            :axis-formats="['currency', 'number']"
          />
        </GFrame>
        <div class="grid items-start gap-8 lg:grid-cols-2">
          <GFrame>
            <div class="p-5 pb-1">
              <h2 class="text-lg font-semibold">Where growth comes from</h2>
              <p class="mt-1 text-sm text-ink/45">
                Revenue by acquisition channel
              </p>
            </div>
            <BreakdownTable :rows="data.channels" />
          </GFrame>
          <GFrame inner-class="p-5">
            <h2 class="text-lg font-semibold">Set your next goal</h2>
            <p class="mb-5 mt-1 text-sm text-ink/55">
              Give the team something to work toward.
            </p>
            <GForm :schema="goalSchema" :state="state" @submit="saveGoal">
              <UFormField label="Goal name" name="name">
                <UInput
                  v-model="state.name"
                  placeholder="December revenue"
                  class="w-full"
                />
              </UFormField>
              <UFormField label="Revenue target ($)" name="target">
                <UInput
                  v-model.number="state.target"
                  type="number"
                  class="w-full"
                />
              </UFormField>
              <UButton type="submit" :loading="goal.status === 'pending'">
                Save goal
              </UButton>
              <p v-if="goal.data" role="status" class="text-sm text-success">
                ✓ {{ goal.data.message }}
              </p>
              <p v-if="goal.error" role="alert" class="text-sm text-ember-ink">
                Couldn’t save this goal. Please try again.
              </p>
            </GForm>
          </GFrame>
        </div>
      </template>
    </Query>
    <p class="pb-4 text-xs text-ink/45">Sample data · Built with Graphed</p>
  </div>
</template>
