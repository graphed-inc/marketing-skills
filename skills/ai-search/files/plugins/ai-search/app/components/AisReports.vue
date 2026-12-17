<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute } from "#imports";
import { useAisQuery, type AisResult } from "../composables/useAisQuery";
import { engineNames, webUrl } from "../utils/ais-data";
import { microsPerCredit } from "../../budget";
import type { AisSection } from "../utils/ais-sections";

const props = defineProps<{
  section: Exclude<
    AisSection["id"],
    "overview" | "plan" | "prompts" | "settings"
  >;
}>();
const route = useRoute();
const pageSize = 25;
const offset = ref(0);
const paged = props.section === "facts" || props.section === "citations";
const report = useAisQuery(props.section, () => {
  if (!paged) return {};
  const { run, domain, truth } = route.query;
  return {
    limit: pageSize,
    offset: offset.value,
    ...(typeof run === "string" ? { runId: run } : {}),
    ...(props.section === "citations" && typeof domain === "string"
      ? { domain }
      : {}),
    ...(props.section === "facts" && typeof truth === "string"
      ? { truth }
      : {}),
  };
});
watch(
  () => [route.query.run, route.query.domain, route.query.truth],
  () => {
    offset.value = 0;
  },
  { flush: "sync" },
);
function canPage(data: AisResult<typeof props.section>) {
  if (Array.isArray(data)) return data.length === pageSize;
  return (
    "outreach" in data &&
    Math.max(data.domains.length, data.urls.length, data.outreach.length) ===
      pageSize
  );
}
const trackedColumns = [
  "Brand",
  "Visibility",
  "Share of voice",
  "Avg. position",
  "Cited",
  "First picks",
];
const otherColumns = ["Brand", "Answers"];
const domainColumns = ["Domain", "Citing answers", "With your brand"];
const outreachColumns = ["Domain", "Rival-only answers"];
const urlColumns = ["Page", "Domain", "Citing answers", "Engines"];
const sourceColumns = ["Assistant", "Sessions"];
const landingColumns = ["Landing page", "Sessions"];
const searchColumns = ["Question", "Clicks", "Impressions", "Avg. position"];
const pageColumns = [
  "Page",
  "Citations",
  "AI sessions",
  "Google clicks",
  "Google impressions",
];
const toolColumns = ["Tool", "Tool calls", "Billed credits", "AI calls"];
const runColumns = ["Run", "Tool calls", "Billed credits", "AI calls"];
const credit = (micros: number | null) =>
  micros === null ? null : (micros / microsPerCredit).toFixed(2);
</script>

<template>
  <div class="min-w-0 space-y-5">
    <Query :query="report" :is-empty="() => false">
      <template #loading>
        <template v-if="section === 'competitors'">
          <AisReportTable title="Tracked brands" :columns="trackedColumns" />
          <AisReportTable
            title="Other brands AI names"
            :columns="otherColumns"
          />
        </template>
        <template v-else-if="section === 'citations'">
          <div class="grid gap-4 xl:grid-cols-2">
            <AisReportTable title="Top domains" :columns="domainColumns" />
            <AisReportTable
              title="Cite rivals, not you"
              :columns="outreachColumns"
            />
          </div>
          <AisReportTable title="Top cited URLs" :columns="urlColumns" />
        </template>
        <GFrame
          v-else-if="section === 'facts'"
          inner-class="divide-y divide-ink/10"
        >
          <div v-for="row in 3" :key="row" class="space-y-3 p-4 sm:p-6">
            <SkeletonText :lines="5" label="Loading fact flags" />
          </div>
        </GFrame>
        <template v-else-if="section === 'traffic'">
          <SkeletonText :lines="1" label="Loading traffic" />
          <div class="grid gap-4 xl:grid-cols-2">
            <AisReportTable
              title="AI sessions by source"
              :columns="sourceColumns"
            />
            <AisReportTable
              title="AI sessions by landing page"
              :columns="landingColumns"
            />
          </div>
          <AisReportTable
            title="Search Console question queries"
            :columns="searchColumns"
          />
          <AisReportTable
            title="Cited pages and traffic"
            :columns="pageColumns"
          />
        </template>
        <template v-else>
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <SkeletonStat v-for="tile in 3" :key="tile" />
          </div>
          <SkeletonText :lines="1" label="Loading usage" />
          <AisReportTable title="Usage by tool" :columns="toolColumns" />
          <AisReportTable title="Usage by run" :columns="runColumns" />
        </template>
      </template>
      <template #default="{ data, refreshing }">
        <template v-if="'discovered' in data">
          <AisReportTable
            title="Tracked brands"
            empty="No brands measured yet"
            description="Run a visibility check to compare tracked brands."
            :columns="trackedColumns"
            :rows="
              data.brands
                .filter(({ answers }) => answers > 0)
                .map((row) => [
                  row.name,
                  `${row.visibility}%`,
                  data.brands.some(({ mentions }) => mentions > 0)
                    ? `${row.sov}%`
                    : null,
                  row.position,
                  `${row.cited}%`,
                  row.firstPicks,
                ])
            "
          />
          <AisReportTable
            title="Other brands AI names"
            empty="No other brands found"
            description="Check additional prompts to see which other brands appear."
            :columns="otherColumns"
            :rows="data.discovered.map((row) => [row.brand, row.answers])"
          />
        </template>
        <template v-if="'outreach' in data">
          <div class="grid gap-4 xl:grid-cols-2">
            <AisReportTable
              title="Top domains"
              empty="No citing domains on this page"
              description="Run a check to collect citations or return to an earlier page."
              :columns="domainColumns"
              :rows="
                data.domains.map((row) => [
                  row.domain,
                  row.answers,
                  row.withBrand,
                ])
              "
            />
            <AisReportTable
              title="Cite rivals, not you"
              empty="No rival-only citations on this page"
              description="Check additional prompts to find more sources."
              :columns="outreachColumns"
              :rows="
                data.outreach.map((row) => [row.domain, row.competitorOnly])
              "
            />
          </div>
          <AisReportTable
            title="Top cited URLs"
            empty="No cited URLs on this page"
            description="Run a check to collect citations or return to an earlier page."
            :columns="urlColumns"
            :rows="
              data.urls.map((row) => [
                { label: row.title || row.url, url: row.url },
                row.domain,
                row.answers,
                row.engines.length,
              ])
            "
          />
        </template>
        <template v-if="Array.isArray(data)">
          <GFrame v-if="!data.length">
            <GEmptyState
              title="No wrong claims found"
              description="Review your verified facts in settings. Future checks flag answers that conflict with them."
            />
          </GFrame>
          <GFrame v-else inner-class="divide-y divide-ink/10">
            <article
              v-for="(flag, index) in data"
              :key="`${flag.runId}-${flag.promptId}-${flag.engine}-${index}`"
              class="space-y-3 p-4 sm:p-6"
            >
              <div class="flex flex-wrap items-center gap-2 text-sm text-muted">
                <GPill>{{ engineNames[flag.engine] }}</GPill>
                <span class="capitalize">{{ flag.severity }} severity</span>
              </div>
              <h2 class="text-lg font-semibold">{{ flag.claim }}</h2>
              <blockquote class="border-l-2 border-ember pl-3 text-sm">
                {{ flag.excerpt }}
              </blockquote>
              <p class="text-sm">
                <span class="font-medium">Verified fact</span> {{ flag.truth }}
              </p>
              <NuxtLink
                :to="{
                  path: '/ai-search/prompts',
                  query: {
                    prompt: flag.promptId,
                    run: flag.runId,
                    engine: flag.engine,
                    text: flag.promptText,
                  },
                }"
                class="text-sm text-ember-ink underline underline-offset-2"
              >
                {{ flag.promptText }}
              </NuxtLink>
            </article>
          </GFrame>
        </template>
        <template v-if="'ga4' in data">
          <p class="text-sm text-muted">Last {{ data.days }} days</p>
          <div v-if="data.ga4.connected" class="grid gap-4 xl:grid-cols-2">
            <AisReportTable
              title="AI sessions by source"
              empty="No AI referral sessions in this period"
              description="Check again after more traffic has synced."
              :columns="sourceColumns"
              :rows="data.ga4.sources.map((row) => [row.name, row.sessions])"
            />
            <AisReportTable
              title="AI sessions by landing page"
              description="Check again after more traffic has synced."
              :columns="landingColumns"
              :rows="data.ga4.landing.map((row) => [row.path, row.sessions])"
              :empty="
                data.ga4.landingAvailable
                  ? 'No AI landing-page sessions'
                  : 'Landing page data has not synced'
              "
            />
          </div>
          <GFrame v-else>
            <GEmptyState
              title="Google Analytics 4 is not connected"
              description="Select a synced property in AI Search settings to see assistant referrals."
            />
          </GFrame>
          <AisReportTable
            v-if="data.gsc.connected"
            title="Search Console question queries"
            empty="No question queries in this period"
            description="Check again after more search data has synced."
            :columns="searchColumns"
            :rows="
              data.gsc.questions.map((row) => [
                row.query,
                row.clicks,
                row.impressions,
                row.position,
              ])
            "
          />
          <GFrame v-else>
            <GEmptyState
              title="Search Console is not connected"
              description="Select a synced site in AI Search settings to see search queries."
            />
          </GFrame>
          <AisReportTable
            title="Cited pages and traffic"
            empty="No cited pages or traffic to compare"
            description="Run a check to collect citations for your pages."
            :columns="pageColumns"
            :rows="
              data.pages.map((row) => [
                row.url && webUrl(row.url)
                  ? { label: row.path, url: row.url }
                  : row.path,
                row.cited,
                data.ga4.landingAvailable ? row.aiSessions : null,
                data.gsc.pagesAvailable ? row.googleClicks : null,
                data.gsc.pagesAvailable ? row.googleImpressions : null,
              ])
            "
          />
          <UButton
            v-if="!data.gsc.connected || !data.ga4.connected"
            variant="outline"
            to="/ai-search/settings"
          >
            Open settings
          </UButton>
        </template>
        <GFrame
          v-if="'tools' in data && !data.tools.length && !data.runs.length"
        >
          <GEmptyState
            title="No recorded usage in the last 30 days"
            description="Run a visibility check to start collecting answers and usage."
          >
            <UButton to="/ai-search" variant="outline">Go to Overview</UButton>
          </GEmptyState>
        </GFrame>
        <template v-else-if="'tools' in data">
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <KpiTile label="Billed credits" :value="data.knownBilledCredits" />
            <KpiTile label="AI calls" :value="data.llmCalls" />
            <KpiTile label="Unpriced calls" :value="data.unpricedCalls" />
          </div>
          <p class="text-sm text-muted">Last 30 days.</p>
          <AisReportTable
            title="Usage by tool"
            empty="No tool usage in the last 30 days"
            description="Usage appears here after checks or research use credits."
            :columns="toolColumns"
            :rows="
              data.tools.map((row) => [
                row.tool,
                row.calls,
                row.estimatedCalls
                  ? `${credit(row.billedMicros)} (includes estimates)`
                  : credit(row.billedMicros),
                row.llmCalls,
              ])
            "
          />
          <AisReportTable
            title="Usage by run"
            empty="No recorded run usage in the last 30 days"
            description="Open Overview to run a visibility check."
            :columns="runColumns"
            :rows="
              data.runs.map((row) => [
                row.runId,
                row.calls,
                row.estimatedCalls
                  ? `${credit(row.billedMicros)} (includes estimates)`
                  : credit(row.billedMicros),
                row.llmCalls,
              ])
            "
          />
        </template>
        <div
          v-if="paged && (offset || canPage(data))"
          class="flex flex-wrap items-center gap-3"
        >
          <UButton
            variant="outline"
            :disabled="offset === 0 || refreshing"
            @click="offset -= pageSize"
          >
            Previous
          </UButton>
          <span class="text-sm text-muted"
            >Page {{ 1 + offset / pageSize }}</span
          >
          <UButton
            variant="outline"
            :disabled="!canPage(data) || refreshing"
            @click="offset += pageSize"
          >
            Next
          </UButton>
        </div>
      </template>
    </Query>
  </div>
</template>
