<script setup lang="ts">
import { useQuery } from "#imports";
import { formatCreditEstimate } from "../../ai-cost";
import {
  dailyTrackingEstimate,
  scheduledLighthouseMaximum,
  scheduledRankCheckMaximum,
  weeklyAuditEstimate,
} from "../../setup-shared";
import {
  asRow,
  asRows,
  displayValue,
  jsonObject,
  type SeoRow,
} from "../utils/seo-data";

const shortlist = useQuery(
  "seo-research/queries/setup-shortlist",
  {},
  jsonObject,
  { awaitInitial: false },
);
const rows = (data: SeoRow) =>
  asRows(asRow(data.research).shortlist).slice(0, 5);
</script>

<template>
  <div class="space-y-5">
    <Query :query="shortlist">
      <template #loading>
        <SkeletonText :lines="5" label="Loading research" />
      </template>
      <template #default="{ data }">
        <ol v-if="rows(data).length" class="divide-y divide-default">
          <li
            v-for="row in rows(data)"
            :key="String(row.keyword)"
            class="space-y-1 py-3"
          >
            <h3 class="font-semibold">{{ row.keyword }}</h3>
            <p class="text-sm text-muted">
              {{ displayValue(row.volume) }} monthly searches · Difficulty
              {{ displayValue(row.kd) }} · Page-one referring domains
              {{ displayValue(asRow(row.barrier).minimum) }} minimum observed
            </p>
            <p class="text-sm">{{ row.fit }}</p>
          </li>
        </ol>
        <p v-else class="text-muted">
          The keyword gap returned no candidates for this market.
        </p>
        <template v-if="asRow(data.gsc).connected">
          <section class="space-y-2 border-t border-default pt-4">
            <h3 class="font-semibold">Search Console almost-there queries</h3>
            <ul
              v-if="asRows(asRow(data.gsc).data).length"
              class="divide-y divide-default text-sm"
            >
              <li
                v-for="row in asRows(asRow(data.gsc).data)"
                :key="String(row.query)"
                class="py-2"
              >
                <p class="font-medium">{{ row.query }}</p>
                <p class="text-muted">
                  Position {{ displayValue(row.position) }} ·
                  {{ displayValue(row.impressions) }} impressions ·
                  {{ displayValue(row.clicks) }} clicks
                </p>
              </li>
            </ul>
            <p v-else class="text-sm text-muted">
              No non-brand queries rank between positions 8 and 20.
            </p>
          </section>
        </template>
        <div class="space-y-2 border-t border-default pt-4">
          <h3 class="font-semibold">Next research options</h3>
          <ul class="space-y-2 text-sm text-muted">
            <li v-if="rows(data).length">
              Track the shortlist from Rank tracking.
              {{
                formatCreditEstimate(
                  dailyTrackingEstimate(rows(data).length, true),
                )
              }}
              per day for {{ rows(data).length }} keywords at one to two results
              pages each. The daily run is capped at
              {{ formatCreditEstimate(scheduledRankCheckMaximum) }} across
              projects.
            </li>
            <li>
              Enable the weekly audit with the App’s
              <code>weeklyAudit</code> setting.
              {{ formatCreditEstimate(weeklyAuditEstimate) }} per project per
              week for four Lighthouse pages. The weekly run is capped at
              {{ formatCreditEstimate(scheduledLighthouseMaximum) }} across
              projects. The crawl is free.
            </li>
            <li>Review link gap opportunities in Backlinks.</li>
            <li>Check Maps visibility with Local grid.</li>
            <li>
              Connect your agent with
              <code>graphed apps mcp &lt;app-slug&gt;</code>.
            </li>
          </ul>
        </div>
      </template>
    </Query>
  </div>
</template>
