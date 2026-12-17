<script setup lang="ts">
import { ref, watch } from "vue";
import type { Engine, Project } from "../../inputs";
import { useAisQuery, type AisResult } from "../composables/useAisQuery";
import { engineNames, highlightBrands, webUrl } from "../utils/ais-data";

const props = defineProps<{
  promptId: string;
  project?: Project;
  runId?: string;
  engine?: Engine;
}>();
const size = 12;
const offset = ref(0);
const answers = useAisQuery("answers", () => ({
  promptId: props.promptId,
  limit: size,
  offset: offset.value,
  ...(props.runId ? { runId: props.runId } : { days: 365 }),
  ...(props.engine ? { engine: props.engine } : {}),
}));
watch(
  () => [props.promptId, props.runId, props.engine],
  () => {
    offset.value = 0;
  },
  { flush: "sync" },
);
const entries = (data: AisResult<"answers">) =>
  data.map((row) => ({
    ...row,
    parts: highlightBrands(
      row.text,
      props.project ? [props.project.brand, ...props.project.aliases] : [],
      props.project?.competitors.map(({ name }) => name) ?? [],
    ),
  }));
</script>

<template>
  <div class="space-y-4">
    <Query :query="answers" :is-empty="() => false">
      <template #loading>
        <GFrame v-for="row in 3" :key="row" inner-class="space-y-3 p-4">
          <SkeletonText :lines="4" label="Loading answers" />
        </GFrame>
      </template>
      <template #default="{ data, refreshing }">
        <GEmptyState
          v-if="!data.length"
          title="No saved answers yet"
          :description="
            offset
              ? 'Return to the previous page to see earlier results.'
              : runId
                ? 'Open this prompt from Prompts to see its full answer history.'
                : 'Run a check with this prompt active to collect answers.'
          "
        />
        <template v-else>
          <p class="flex flex-wrap gap-2 text-xs text-muted">
            <span class="rounded bg-ember/15 px-2 py-1 text-ember-ink"
              >Your brand</span
            >
            <span class="rounded bg-ink/10 px-2 py-1 text-ink"
              >Tracked rival</span
            >
          </p>
          <GFrame
            v-for="answer in entries(data)"
            :key="`${answer.engine}-${answer.runId}`"
            inner-class="space-y-3 p-4"
          >
            <header class="flex flex-wrap items-baseline justify-between gap-2">
              <h3 class="font-semibold">{{ engineNames[answer.engine] }}</h3>
              <time class="text-xs text-muted" :datetime="answer.capturedAt">{{
                answer.capturedAt.slice(0, 10)
              }}</time>
            </header>
            <p
              v-if="answer.ok"
              class="text-sm leading-6 wrap-break-word whitespace-pre-wrap"
            >
              <template v-for="(part, index) in answer.parts" :key="index">
                <mark
                  v-if="part.tone"
                  :class="
                    part.tone === 'brand'
                      ? 'rounded bg-ember/15 text-ember-ink'
                      : 'rounded bg-ink/10 text-ink'
                  "
                  >{{ part.text }}</mark
                ><template v-else>{{ part.text }}</template>
              </template>
            </p>
            <p v-else class="text-sm text-muted">
              {{ answer.error || "No answer was returned." }}
            </p>
            <p v-if="answer.warning" class="text-sm text-muted">
              {{ answer.warning }}
            </p>
            <div v-if="answer.sources.length" class="space-y-2 text-sm">
              <h4 class="font-medium">Citations</h4>
              <ul class="list-inside list-disc space-y-1 wrap-break-word">
                <li v-for="(source, index) in answer.sources" :key="index">
                  <a
                    v-if="webUrl(source.url)"
                    :href="webUrl(source.url)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="text-ember-ink underline underline-offset-2"
                    >{{ source.title || source.url }}</a
                  >
                  <span v-else>{{ source.title || source.url }}</span>
                </li>
              </ul>
            </div>
          </GFrame>
        </template>
        <div v-if="offset || data.length === size" class="flex gap-2">
          <UButton
            variant="outline"
            :disabled="!offset || refreshing"
            @click="offset -= size"
          >
            Previous
          </UButton>
          <UButton
            variant="outline"
            :disabled="data.length !== size || refreshing"
            @click="offset += size"
          >
            More answers
          </UButton>
        </div>
      </template>
    </Query>
  </div>
</template>
