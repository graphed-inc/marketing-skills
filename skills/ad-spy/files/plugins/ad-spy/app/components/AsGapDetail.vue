<script setup lang="ts">
import { computed, ref } from "vue";
import { useQueryState } from "#imports";
import { conceptsEstimate } from "../../budget";
import type { useAsQuery, AsResult } from "../composables/useAsQuery";
import { useAsRun } from "../composables/useAsRun";
import {
  estimateText,
  percent,
  platformNames,
  safeHttpUrl,
} from "../utils/as-display";

const props = defineProps<{
  runId: string;
  persona: number;
  need: number;
  query: ReturnType<typeof useAsQuery<"cell">>;
}>();
defineEmits<{ close: [] }>();
const runs = useAsRun();
const state = useQueryState(() => props.query);
const loadedCell = computed(() =>
  state.value.state === "success" ? state.value.data : undefined,
);
function canWrite(data: NonNullable<AsResult<"cell">>) {
  return data.metrics.voices >= 2 && data.metrics.score > 0;
}
const confirming = ref(false);
function write() {
  if (!loadedCell.value || !canWrite(loadedCell.value) || runs.state.busy)
    return;
  confirming.value = false;
  void runs.run(
    "concepts",
    {
      confirmed: true,
      runId: props.runId,
      persona: props.persona,
      need: props.need,
    },
    ["cell"],
  );
}
</script>

<template>
  <USlideover
    :open="true"
    :title="loadedCell?.need[1] ?? 'Gap evidence'"
    :description="loadedCell?.persona"
    :ui="{ content: 'max-w-xl' }"
    @update:open="
      (open) => {
        if (!open) $emit('close');
      }
    "
  >
    <template #body>
      <Query :query="query">
        <template #loading>
          <div
            role="status"
            aria-busy="true"
            aria-label="Loading gap evidence"
            class="space-y-6"
          >
            <div class="grid grid-cols-3 gap-2 rounded-lg bg-ink/5 p-3">
              <div
                v-for="tile in 3"
                :key="tile"
                class="grid justify-items-center gap-1"
              >
                <Skeleton decorative class="h-3 w-12" />
                <Skeleton decorative class="h-7 w-10" />
              </div>
            </div>
            <SkeletonText decorative :lines="4" />
            <SkeletonText decorative :lines="4" />
            <SkeletonText decorative :lines="2" />
          </div>
        </template>
        <template #error="{ retry }">
          <AsQueryError title="Couldn’t load gap evidence" @retry="retry()" />
        </template>
        <template #empty>
          <GEmptyState
            title="Gap evidence unavailable"
            description="Close this panel and choose another cell in the matrix."
          />
        </template>
        <template #default="{ data: cell }">
          <div class="space-y-6 break-words">
            <dl
              class="grid grid-cols-3 gap-2 rounded-lg bg-ink/5 p-3 text-center"
            >
              <div>
                <dt class="text-xs text-muted">Demand</dt>
                <dd class="text-lg font-semibold">
                  {{ percent(cell.metrics.demand) }}
                </dd>
              </div>
              <div>
                <dt class="text-xs text-muted">Coverage</dt>
                <dd class="text-lg font-semibold">
                  {{ percent(cell.metrics.coverage) }}
                </dd>
              </div>
              <div>
                <dt class="text-xs text-muted">Gap score</dt>
                <dd class="text-lg font-semibold">
                  {{ percent(cell.metrics.score) }}
                </dd>
              </div>
            </dl>
            <section class="space-y-2">
              <h3 class="font-semibold">Customer quotes</h3>
              <UAlert
                v-if="cell.weakEvidence"
                color="warning"
                :title="cell.weakEvidence"
              />
              <p v-if="!cell.quotes.length" class="text-sm text-muted">
                No quotes in this cell.
              </p>
              <figure
                v-for="(quote, index) in cell.quotes"
                :key="index"
                class="space-y-1 border-l-2 border-ember/60 pl-3"
              >
                <blockquote>{{ quote.quote }}</blockquote>
                <figcaption class="text-sm text-muted">
                  <a
                    v-if="safeHttpUrl(quote.url)"
                    :href="safeHttpUrl(quote.url)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="text-ember-ink underline"
                    >{{ quote.title || quote.source }}</a
                  >
                  <span v-else>{{ quote.title || quote.source }}</span>
                </figcaption>
              </figure>
            </section>
            <section class="space-y-2">
              <h3 class="font-semibold">Competitor ads</h3>
              <p v-if="!cell.ads.length" class="text-sm text-muted">
                No mapped ads in this cell.
              </p>
              <ul
                v-else
                class="divide-y divide-ink/10 rounded-lg border border-ink/10"
              >
                <li
                  v-for="{ ad } in cell.ads"
                  :key="ad.id"
                  class="grid gap-1 p-3"
                >
                  <span class="text-xs text-muted"
                    >{{ platformNames[ad.platform] }} ·
                    {{ ad.advertiser }}</span
                  >
                  <span class="text-sm font-medium">{{
                    ad.headline || ad.hook || "Untitled ad"
                  }}</span>
                  <p v-if="ad.copy" class="line-clamp-2 text-sm text-muted">
                    {{ ad.copy }}
                  </p>
                </li>
              </ul>
            </section>
            <section class="space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h3 class="font-semibold">Saved concepts</h3>
                <UButton
                  v-if="canWrite(cell)"
                  :disabled="runs.state.busy"
                  @click="confirming = true"
                >
                  Write concepts
                </UButton>
              </div>
              <p
                v-if="runs.state.busy"
                role="status"
                class="text-sm text-muted"
              >
                {{ runs.state.message }}
              </p>
              <UAlert
                v-if="runs.state.error"
                color="error"
                :title="runs.state.error"
              />
              <p v-if="!canWrite(cell)" class="text-sm text-muted">
                Concepts require an open gap with at least two buyer quotes.
              </p>
              <p v-if="!cell.concepts.length" class="text-sm text-muted">
                No concepts saved for this cell.
              </p>
              <div
                v-for="{ runId: id, content } in cell.concepts"
                :key="id"
                class="space-y-2"
              >
                <p class="text-sm text-muted">{{ content.positioning }}</p>
                <details
                  v-for="concept in content.concepts"
                  :key="concept.title"
                  class="rounded-lg border border-ink/10 p-3"
                >
                  <summary class="cursor-pointer font-medium">
                    {{ concept.title }}
                    <UBadge
                      v-if="concept.verify"
                      color="warning"
                      variant="soft"
                      size="sm"
                    >
                      Verify
                    </UBadge>
                  </summary>
                  <p class="mt-2 text-sm text-muted">
                    {{ concept.format }} · {{ concept.angle }}
                  </p>
                  <p class="my-2">{{ concept.hook }}</p>
                  <ol class="list-decimal space-y-1 pl-5 text-sm">
                    <li v-for="(line, index) in concept.script" :key="index">
                      {{ line }}
                    </li>
                  </ol>
                  <p class="mt-2 text-sm">
                    <span class="font-medium">CTA</span> {{ concept.cta }}
                  </p>
                  <p v-if="concept.claim" class="mt-2 text-sm">
                    <span class="font-medium">Product claim</span>
                    {{ concept.claim }}
                  </p>
                  <p v-else-if="concept.verify" class="mt-2 text-sm text-muted">
                    This ad may state a fact your product profile doesn't
                    support. Check the copy before you use it.
                  </p>
                  <ul class="mt-2 text-sm text-muted">
                    <li
                      v-for="(words, index) in concept.customerWords"
                      :key="index"
                    >
                      “{{ words }}”
                    </li>
                  </ul>
                </details>
              </div>
            </section>
          </div>
        </template>
      </Query>
    </template>
  </USlideover>
  <AsConfirm
    v-if="confirming && loadedCell && canWrite(loadedCell)"
    title="Write ad concepts"
    :cost="estimateText(conceptsEstimate)"
    description="Save ad concepts based on the quotes and competitor ads in this cell."
    @confirm="write"
    @close="confirming = false"
  />
</template>
