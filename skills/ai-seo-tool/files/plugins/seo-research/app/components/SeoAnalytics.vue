<script setup lang="ts">
import { ref } from "vue";
import { useQuery } from "#imports";
import { z } from "zod";
import {
  asRow,
  asRows,
  ga4Total,
  jsonObject,
  numericValue,
  reportDateLabel,
  savedReport,
  type SeoRow,
} from "../utils/seo-data";

const props = defineProps<{ projectId: string; section: "ga4" | "usage" }>();
const period = ref<{ preset: "7d" | "30d" | "90d" | "12m" | "custom" }>({
  preset: "30d",
});
const allRuns = "all";
const selectedRun = ref(allRuns);
const scope = () => ({
  projectId: props.projectId,
  days: Number.parseInt(period.value.preset),
  ...(props.section === "usage" && selectedRun.value !== allRuns
    ? { runId: selectedRun.value }
    : {}),
});
const read = useQuery(
  `seo-research/queries/${props.section}`,
  scope,
  jsonObject,
  { awaitInitial: false },
);
const runs =
  props.section === "usage"
    ? useQuery(
        "seo-research/queries/recent-runs",
        { projectId: props.projectId },
        z.array(savedReport.omit({ result: true })),
        { awaitInitial: false },
      )
    : undefined;
const toolFields = (data: SeoRow) => [
  "tool",
  "calls",
  "pricedCalls",
  "billedMicros",
  ...(asRows(data.tools).some((row) => numericValue(row.estimatedCalls) > 0)
    ? ["estimatedCalls"]
    : []),
];
const pageFields = (hasPageSessions: boolean) =>
  hasPageSessions
    ? [
        "page",
        "sessions",
        "engaged",
        "keyEvents",
        "revenue",
        "views",
        "engagementRate",
      ]
    : [
        "page",
        "views",
        "users",
        "avgEngagementSeconds",
        "keyEvents",
        "revenue",
      ];
const billed = (micros: number) => micros / 1_000_000;
</script>

<template>
  <div class="space-y-5">
    <PeriodPicker
      v-model="period"
      :presets="['7d', '30d', '90d']"
      :allow-custom="false"
    />
    <Query :query="read">
      <template #loading>
        <div
          class="grid gap-4"
          :class="
            section === 'ga4'
              ? 'sm:grid-cols-2 lg:grid-cols-4'
              : 'sm:grid-cols-3'
          "
        >
          <SkeletonStat
            v-for="metric in section === 'ga4' ? 4 : 3"
            :key="metric"
          />
        </div>
        <GFrame inner-class="space-y-3 p-5"><SkeletonChart /></GFrame>
        <SkeletonTable :columns="4" />
      </template>
      <template #default="{ data }">
        <template v-if="section === 'ga4'">
          <template v-if="data.hasData">
            <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <KpiTile label="Sessions" :value="ga4Total(data, 'sessions')" />
              <KpiTile
                label="Engaged sessions"
                :value="ga4Total(data, 'engaged')"
              />
              <KpiTile
                label="Organic sessions"
                :value="ga4Total(data, 'organicSessions')"
              />
              <KpiTile
                label="Key events"
                :value="numericValue(data.keyEvents)"
              />
            </div>
            <p
              v-if="Array.isArray(data.unavailable) && data.unavailable.length"
              class="text-sm text-muted"
            >
              A dash means no synced GA4 report measures that total.
            </p>
            <GFrame inner-class="space-y-3 p-5">
              <h2 class="text-lg font-semibold">Sessions by source</h2>
              <BarChart
                v-if="asRows(data.sources).length"
                name="Sessions"
                :labels="
                  asRows(data.sources).map(({ source }) => String(source))
                "
                :values="
                  asRows(data.sources).map(({ sessions }) =>
                    numericValue(sessions),
                  )
                "
              />
              <GEmptyState
                v-else
                title="No source data for this period"
                description=""
              />
            </GFrame>
            <div class="space-y-2">
              <p
                v-if="
                  asRows(data.pages).length &&
                  (!data.hasPageSessions ||
                    asRows(data.pages).some(
                      ({ sessions, engaged }) =>
                        sessions === null || engaged === null,
                    ))
                "
                class="text-sm text-muted"
              >
                Page-level session metrics are unavailable where GA4 hasn’t
                synced page engagement data.
              </p>
              <SeoTable
                title="Page engagement"
                :rows="asRows(data.pages)"
                :fields="pageFields(data.hasPageSessions === true)"
                empty="No GA4 page data for this period"
              />
            </div>
          </template>
          <GEmptyState
            v-else-if="data.connected"
            title="No GA4 data for this period"
            description="Try a different reporting period."
          />
          <GEmptyState
            v-else
            title="GA4 isn’t connected"
            description="In Graphed Warehouse, select this project’s account and connect its GA4 property."
          >
            <UButton
              to="https://graphed.com/warehouse/create/google-analytics"
              target="_blank"
              variant="outline"
            >
              Connect GA4
            </UButton>
          </GEmptyState>
        </template>
        <template v-else>
          <div class="grid gap-4 sm:grid-cols-3">
            <KpiTile
              label="Known billed credits"
              :value="numericValue(data.knownBilledCredits)"
            />
            <KpiTile
              label="Calls without a price"
              :value="numericValue(data.unpricedCalls)"
            />
            <KpiTile
              label="All-time billed spend"
              :value="billed(numericValue(asRow(data.windows).all))"
              format="currency"
            />
          </div>
          <GFrame inner-class="space-y-3 p-5">
            <h2 class="text-lg font-semibold">Daily tool calls</h2>
            <BarChart
              v-if="asRows(data.daily).length"
              name="Calls"
              :labels="asRows(data.daily).map(({ day }) => String(day))"
              :values="
                asRows(data.daily).map(({ calls }) => numericValue(calls))
              "
            />
            <GEmptyState
              v-else
              title="No paid tool calls"
              description="Run research to see provider usage for this project."
            />
          </GFrame>
          <SeoTable
            title="Tool usage"
            :rows="asRows(data.tools)"
            :fields="toolFields(data)"
          />
        </template>
      </template>
    </Query>
    <Query v-if="runs" :query="runs">
      <template #loading>
        <SeoTable
          title="Recent runs"
          :rows="[]"
          :skeleton-rows="5"
          :fields="['kind', 'status', 'completedAt', 'runId']"
        />
      </template>
      <template #empty>
        <GEmptyState title="No recent runs" description="" />
      </template>
      <template #default="{ data }">
        <SeoTable
          title="Recent runs"
          :rows="data"
          :fields="['kind', 'status', 'completedAt', 'runId']"
        />
        <USelect
          v-model="selectedRun"
          :items="[
            { value: allRuns, label: 'All runs' },
            ...data.map(({ kind, runId, completedAt }) => ({
              value: runId,
              label: `${kind} · ${reportDateLabel(completedAt)}`,
            })),
          ]"
          aria-label="Filter usage by run"
        />
        <SeoRunDetail
          v-if="selectedRun !== allRuns"
          :project-id="projectId"
          :run-id="selectedRun"
        />
      </template>
    </Query>
  </div>
</template>
