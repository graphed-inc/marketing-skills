<script setup lang="ts">
import { computed } from "vue";
import { auditHealthBasis, groupAuditIssues } from "../../audit-issues";
import { asRow, asRows, numericValue, type SeoRow } from "../utils/seo-data";

const props = defineProps<{ data: SeoRow }>();
const groups = computed(() =>
  groupAuditIssues(
    asRows(props.data.issues).flatMap(({ code, url, detail }) =>
      typeof code === "string" && typeof url === "string"
        ? [
            {
              code,
              url,
              detail: typeof detail === "string" ? detail : undefined,
            },
          ]
        : [],
    ),
  ),
);
const speed = computed(() =>
  asRows(props.data.speed).map((row) => ({
    url: row.url ?? null,
    performance: asRow(row.scores).performance ?? null,
    "LCP (ms)": row.lcp ?? null,
    CLS: typeof row.cls === "number" ? row.cls.toFixed(3) : null,
    "TBT (ms)": row.tbt ?? null,
    error:
      row.error ??
      (row.lighthouse === false ? "Lighthouse returned no scores." : null),
  })),
);
const health = computed(() =>
  typeof props.data.health === "number" ? `${props.data.health} / 100` : "—",
);
</script>

<template>
  <div class="space-y-5">
    <GFrame inner-class="space-y-4 p-5">
      <div>
        <h2 class="text-lg font-semibold">Crawl health</h2>
        <p class="mt-1 text-3xl font-semibold tabular-nums">{{ health }}</p>
        <p class="mt-1 text-sm text-muted">
          {{
            data.healthBasis === auditHealthBasis
              ? "Percentage of crawled pages with no errors."
              : "Legacy score based on crawled pages with no reported issues."
          }}
        </p>
      </div>
      <dl class="flex flex-wrap gap-x-8 gap-y-2 text-sm">
        <div>
          <dt class="text-muted">Crawled pages</dt>
          <dd class="font-semibold tabular-nums">
            {{ numericValue(data.crawled) }}
          </dd>
        </div>
        <div>
          <dt class="text-muted">Sitemap URLs</dt>
          <dd class="font-semibold tabular-nums">
            {{ numericValue(data.sitemapUrls) }}
          </dd>
        </div>
      </dl>
    </GFrame>
    <GFrame inner-class="space-y-3 p-5">
      <h2 class="text-lg font-semibold">Issues</h2>
      <p v-if="!groups.length" class="text-sm text-muted">
        No issues were reported.
      </p>
      <div v-else class="divide-y divide-default">
        <article
          v-for="group in groups"
          :key="group.code"
          class="space-y-2 py-3"
        >
          <h3 class="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
            <UBadge
              class="capitalize"
              variant="subtle"
              :color="group.severity === 'notice' ? 'neutral' : group.severity"
            >
              {{ group.severity }}
            </UBadge>
            <span
              >{{ group.count }} {{ group.count === 1 ? "URL" : "URLs" }} ·
              {{ group.label }}</span
            >
          </h3>
          <p class="text-sm text-muted">
            <strong>Fix</strong> · {{ group.fix }}
          </p>
          <details>
            <summary
              class="cursor-pointer rounded-md text-sm text-muted focus-visible:outline-2 focus-visible:outline-primary"
            >
              Affected URLs
            </summary>
            <ul class="mt-2 space-y-2 break-all text-sm">
              <li
                v-for="issue in group.issues"
                :key="JSON.stringify([issue.url, issue.detail])"
              >
                {{ issue.url }}
                <span v-if="issue.detail" class="block text-muted">{{
                  issue.detail
                }}</span>
              </li>
            </ul>
          </details>
        </article>
      </div>
    </GFrame>
    <SeoTable v-if="speed.length" title="Mobile Lighthouse" :rows="speed" />
  </div>
</template>
