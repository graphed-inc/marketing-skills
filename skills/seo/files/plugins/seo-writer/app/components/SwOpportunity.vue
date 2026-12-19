<script setup lang="ts">
import { ref } from "vue";
import { z } from "zod";
import { useSwRun } from "../composables/useSwRun";
import { articleLink } from "../utils/sw-data";
import type { Opportunity } from "../utils/sw-opportunity";

const props = defineProps<{ opportunity: Opportunity }>();
const runs = useSwRun();
const itemId = ref("");
const failed = ref(false);
const added = z.object({ items: z.array(z.object({ id: z.string() })).min(1) });

async function add(selection: Opportunity["selection"]) {
  const { projectId } = props.opportunity;
  try {
    const result = await runs.start("add-queue", { projectId, selection }, [
      "queue",
      "brief",
    ]);
    itemId.value = added.parse(result).items[0]?.id ?? "";
  } catch {
    // The workspace shows the Run's error.
    failed.value = true;
  }
}
</script>

<template>
  <section aria-labelledby="sw-opportunity-title">
    <GFrame
      inner-class="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5"
    >
      <div class="min-w-0 space-y-1">
        <h2 id="sw-opportunity-title" class="text-sm text-muted">
          From SEO Research
        </h2>
        <p class="text-lg font-semibold wrap-anywhere text-highlighted">
          {{ opportunity.keyword }}
        </p>
        <p v-if="opportunity.evidence.length" class="text-sm text-muted">
          {{ opportunity.evidence.join(" · ") }}
        </p>
        <p
          v-if="failed && !itemId && opportunity.selection.source !== 'manual'"
          class="text-sm"
        >
          The research this link came from may be gone. Add the keyword on its
          own to keep going. It won’t have saved search volume or difficulty.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <SwOpportunityBrief
          v-if="itemId"
          :project-id="opportunity.projectId"
          :item-id="itemId"
          :keyword="opportunity.keyword"
          :expects-evidence="
            opportunity.selection.source === 'manual' &&
            Boolean(opportunity.selection.searchConsole)
          "
        />
        <template v-else>
          <UButton
            :disabled="runs.state.busy"
            @click="add(opportunity.selection)"
          >
            {{ failed ? "Try again" : "Add to queue" }}
          </UButton>
          <UButton
            v-if="failed && opportunity.selection.source !== 'manual'"
            variant="outline"
            :disabled="runs.state.busy"
            @click="
              add({ source: 'manual', keywords: [opportunity.keyword] })
            "
          >
            Add keyword only
          </UButton>
        </template>
        <UButton
          variant="ghost"
          color="neutral"
          :to="articleLink('queue', opportunity.projectId)"
        >
          Dismiss
        </UButton>
      </div>
    </GFrame>
  </section>
</template>
