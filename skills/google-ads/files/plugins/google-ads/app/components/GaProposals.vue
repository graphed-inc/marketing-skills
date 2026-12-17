<script setup lang="ts">
import { computed, ref } from "vue";
import {
  adGroupOnlyNotice,
  isAdGroupOnly,
  kinds,
  type Proposal,
} from "../../domain-shared";
import { platformExplanation } from "../../settings-shared";
import {
  approvedCsv,
  approvedProposals,
  kindLabels,
  proposalTitle,
} from "../../ui-shared";
const proposals = useGaQuery("proposals");
const result = useQueryState(proposals);
const summary = computed(() => {
  if (result.value.state !== "success") return;
  const rows = result.value.data;
  const { exported, leftOut } = approvedProposals(rows);
  return {
    groups: kinds
      .map((kind) => ({ kind, rows: rows.filter((row) => row.kind === kind) }))
      .filter(({ rows }) => rows.length),
    approved: exported.length + leftOut.length,
    exported: exported.length,
    leftOut: leftOut.length,
    proposed: rows.filter(({ status }) => status === "proposed").length,
  };
});
const client = useGraphed();
const pending = ref("");
const failure = ref("");
const detailId = ref<string>();
const detail = computed(() =>
  result.value.state === "success"
    ? result.value.data.find(({ id }) => id === detailId.value)
    : undefined,
);
const fmt = useFormat();

async function decide(id: string, decision: "approve" | "reject") {
  pending.value = id;
  failure.value = "";
  try {
    await client.call(`google-ads/actions/${decision}-proposal`, { id });
    await proposals.refetch();
  } catch (cause) {
    failure.value =
      cause instanceof Error ? cause.message : "Couldn’t save decision.";
  } finally {
    pending.value = "";
  }
}
function needsNewReview(row: Proposal) {
  return (
    isAdGroupOnly(row) &&
    (row.status === "proposed" || row.status === "approved")
  );
}
function download(rows: Proposal[]) {
  const href = URL.createObjectURL(
    new Blob([approvedCsv(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const link = Object.assign(document.createElement("a"), {
    href,
    download: "google-ads-approved.csv",
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
</script>

<template>
  <div class="space-y-5">
    <UAlert v-if="failure" color="error" role="alert" :title="failure" />
    <Query :query="proposals">
      <template #loading>
        <div class="space-y-5">
          <GFrame
            inner-class="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5"
          >
            <SkeletonText
              :lines="2"
              class="w-full max-w-xl"
              label="Loading proposal counts"
            />
            <Skeleton decorative class="h-8 w-48" />
          </GFrame>
          <GFrame inner-class="space-y-4 p-4 sm:p-6">
            <SkeletonText
              :lines="1"
              class="w-40"
              label="Loading proposal group"
            />
            <GaListSkeleton label="Loading proposals" />
          </GFrame>
        </div>
      </template>
      <template #empty>
        <GEmptyState
          title="No proposals yet"
          description="Run a review to generate proposals."
        >
          <UButton to="/google-ads">Open overview</UButton>
        </GEmptyState>
      </template>
      <template #default="{ data, refreshing }">
        <div v-if="summary" class="space-y-5" :aria-busy="refreshing">
          <GFrame
            inner-class="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5"
          >
            <div class="space-y-1">
              <p class="font-semibold">
                {{ summary.proposed }} to review ·
                {{ summary.approved }} approved
              </p>
              <p id="ga-apply-explanation" class="max-w-xl text-sm text-muted">
                {{ platformExplanation }}
              </p>
              <p
                v-if="summary.leftOut"
                id="ga-left-out"
                class="flex max-w-xl gap-1.5 text-sm"
              >
                <UIcon
                  name="i-lucide-triangle-alert"
                  class="mt-0.5 size-4 shrink-0 text-warning"
                /><span
                  >{{ summary.leftOut }} approved
                  {{ summary.leftOut === 1 ? "proposal is" : "proposals are" }}
                  left out of the export, because the figures cover one ad group
                  only.
                </span>
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <UButton
                :disabled="!summary.exported"
                :aria-describedby="summary.leftOut ? 'ga-left-out' : undefined"
                icon="i-lucide-download"
                @click="download(data)"
              >
                Export
              </UButton>
              <UButton
                variant="outline"
                disabled
                aria-describedby="ga-apply-explanation"
              >
                Apply approved
              </UButton>
            </div>
          </GFrame>
          <GFrame
            v-for="{ kind, rows } in summary.groups"
            :key="kind"
            inner-class="space-y-4 p-4 sm:p-6"
          >
            <h2 class="text-lg font-semibold">{{ kindLabels[kind] }}</h2>
            <ul class="divide-y divide-ink/10">
              <li
                v-for="row in rows"
                :key="row.id"
                class="flex flex-wrap items-start justify-between gap-3 py-3"
              >
                <div class="min-w-0 space-y-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <h3 class="break-words font-medium">
                      {{ proposalTitle(row.change) }}
                    </h3>
                    <GPill
                      :tone="
                        row.status === 'approved' || row.status === 'applied'
                          ? 'success'
                          : row.status === 'blocked-by-guard'
                            ? 'ember'
                            : 'neutral'
                      "
                    >
                      {{ row.status }}
                    </GPill>
                  </div>
                  <p class="text-sm text-muted">
                    {{ row.change.campaign }} · {{ row.reason }}
                  </p>
                  <p
                    v-if="row.evidence.spend !== undefined"
                    class="text-xs tabular-nums text-muted"
                  >
                    {{ fmt.currency(row.evidence.spend) }} spend
                    <template v-if="row.evidence.conversions !== undefined">
                      · {{ row.evidence.conversions }} conversions
                    </template>
                    <template v-if="row.evidence.scope">
                      across the campaign
                    </template>
                  </p>
                  <p
                    v-if="needsNewReview(row)"
                    class="flex max-w-xl gap-1.5 text-sm"
                  >
                    <UIcon
                      name="i-lucide-triangle-alert"
                      class="mt-0.5 size-4 shrink-0 text-warning"
                    /><span
                      >{{ adGroupOnlyNotice }}
                      <template v-if="row.status === 'approved'">
                        Rejecting it here doesn’t undo anything already imported
                        into Google Ads.
                      </template>
                    </span>
                  </p>
                </div>
                <div class="flex flex-wrap gap-1.5">
                  <UButton size="sm" variant="ghost" @click="detailId = row.id">
                    Details
                  </UButton>
                  <UButton
                    v-if="row.status === 'proposed'"
                    size="sm"
                    variant="outline"
                    :disabled="Boolean(pending) || needsNewReview(row)"
                    @click="decide(row.id, 'approve')"
                  >
                    Approve
                  </UButton>
                  <UButton
                    v-if="row.status === 'proposed' || needsNewReview(row)"
                    size="sm"
                    variant="ghost"
                    :disabled="Boolean(pending)"
                    @click="decide(row.id, 'reject')"
                  >
                    Reject
                  </UButton>
                </div>
              </li>
            </ul>
          </GFrame>
          <UModal
            :open="Boolean(detail)"
            :title="detail ? proposalTitle(detail.change) : 'Proposal details'"
            :close="false"
            @update:open="
              (open) => {
                if (!open) detailId = undefined;
              }
            "
          >
            <template #body>
              <div v-if="detail" class="space-y-4">
                <GPill>{{ kindLabels[detail.kind] }}</GPill>
                <p>{{ detail.reason }}</p>
                <dl class="grid grid-cols-2 gap-3 text-sm">
                  <dt class="text-muted">Campaign</dt>
                  <dd>{{ detail.change.campaign }}</dd>
                  <template
                    v-if="'adGroup' in detail.change && detail.change.adGroup"
                  >
                    <dt class="text-muted">Ad group</dt>
                    <dd>{{ detail.change.adGroup }}</dd>
                  </template>
                  <template v-if="'matchType' in detail.change">
                    <dt class="text-muted">Match type</dt>
                    <dd>{{ detail.change.matchType }}</dd>
                  </template>
                  <template
                    v-if="
                      detail.change.kind === 'budget' && detail.change.counter
                    "
                  >
                    <dt class="text-muted">New daily budget</dt>
                    <dd>{{ fmt.currency(detail.change.nextDaily) }}</dd>
                    <dt class="text-muted">
                      {{ detail.change.counter.campaign }} daily budget
                    </dt>
                    <dd>{{ fmt.currency(detail.change.counter.nextDaily) }}</dd>
                  </template>
                  <template v-if="detail.evidence.spend !== undefined">
                    <dt class="text-muted">Spend</dt>
                    <dd>{{ fmt.currency(detail.evidence.spend) }}</dd>
                  </template>
                  <template v-if="detail.evidence.conversions !== undefined">
                    <dt class="text-muted">Conversions</dt>
                    <dd>{{ detail.evidence.conversions }}</dd>
                  </template>
                  <template v-if="detail.evidence.scope">
                    <dt class="text-muted">Measured across</dt>
                    <dd>The whole campaign</dd>
                  </template>
                  <template v-if="detail.evidence.lookbackDays">
                    <dt class="text-muted">Lookback</dt>
                    <dd>{{ detail.evidence.lookbackDays }} days</dd>
                  </template>
                  <template v-if="detail.guard">
                    <dt class="text-muted">Guard</dt>
                    <dd>{{ detail.guard.replaceAll("_", " ") }}</dd>
                  </template>
                </dl>
                <p v-if="detail.evidence.note" class="text-sm text-muted">
                  {{ detail.evidence.note }}
                </p>
              </div>
            </template>
            <template #footer>
              <UButton variant="outline" @click="detailId = undefined">
                Close details
              </UButton>
            </template>
          </UModal>
        </div>
      </template>
    </Query>
  </div>
</template>
