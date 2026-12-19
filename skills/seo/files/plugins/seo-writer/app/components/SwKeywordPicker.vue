<script setup lang="ts">
import { computed, ref } from "vue";
import type { z } from "zod";
import type { sourceSelection } from "../../inputs";
import { useSwQuery, type SwResult } from "../composables/useSwQuery";

const props = defineProps<{ projectId: string; maximum: number }>();
type Selection = Exclude<
  z.output<typeof sourceSelection>,
  { source: "manual" }
>;
const selected = defineModel<Selection>();
const position = ref({
  source:
    selected.value?.source === "list"
      ? `list:${selected.value.listId}`
      : (selected.value?.source ?? ""),
  runId:
    selected.value?.source === "shortlist" ? selected.value.runId : undefined,
  offset: 0,
});
const source = computed({
  get: () => position.value.source,
  set: (source: string) => {
    position.value = { source, runId: undefined, offset: 0 };
    selected.value = undefined;
  },
});
const listId = computed(() =>
  source.value.startsWith("list:") ? source.value.slice(5) : "",
);
const sources = useSwQuery("keyword-sources", () => ({
  projectId: props.projectId,
  ...(position.value.runId ? { runId: position.value.runId } : {}),
  ...(listId.value
    ? { listId: listId.value, offset: position.value.offset, limit: 20 }
    : {}),
}));
function move(offset: number) {
  position.value.offset = offset;
}
function toggle(keyword: string, event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const keywords = selected.value?.keywords ?? [];
  const next = event.target.checked
    ? [...keywords, keyword]
    : keywords.filter((item) => item !== keyword);
  selected.value = !next.length
    ? undefined
    : listId.value
      ? { source: "list", listId: listId.value, keywords: next }
      : {
          source: "shortlist",
          ...(position.value.runId ? { runId: position.value.runId } : {}),
          keywords: next,
        };
}
function keywords(data: SwResult<"keyword-sources">) {
  return source.value === "shortlist"
    ? data.shortlist?.keywords
    : data.list?.keywords;
}
</script>

<template>
  <div class="space-y-3">
    <Query :query="sources">
      <template #loading>
        <div class="space-y-1">
          <span class="text-sm font-medium">Keyword source</span>
          <Skeleton class="h-10 w-full" label="Loading keyword sources" />
        </div>
        <div v-if="source" class="space-y-2">
          <Skeleton decorative class="h-5 w-40" />
          <div class="space-y-2 rounded-xl border border-ink/10 p-2">
            <SkeletonText :lines="5" label="Loading keywords" />
          </div>
        </div>
      </template>
      <template #default="{ data }">
        <label class="grid gap-1 text-sm font-medium">
          Keyword source
          <select
            v-model="source"
            class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2"
          >
            <option value="">Select a list or shortlist</option>
            <option
              v-for="list in data.lists"
              :key="list.id"
              :value="`list:${list.id}`"
            >
              {{ list.name }}
            </option>
            <option v-if="data.shortlist" value="shortlist">
              {{ position.runId ? "Linked gap shortlist" : "Latest gap shortlist" }}
            </option>
          </select>
        </label>
        <p
          v-if="!data.lists.length && !data.shortlist"
          class="text-sm text-muted"
        >
          Create a keyword list or run keyword-gap research in
          <NuxtLink to="/seo" class="text-ember-ink underline">
            SEO Research
</NuxtLink
          >.
        </p>
        <template v-if="source">
          <p v-if="!keywords(data)?.length" class="text-sm text-muted">
            {{
              position.offset
                ? "No keywords on this page. Go back to the previous page."
                : "This source has no keywords. Choose another source or enter a keyword manually."
            }}
          </p>
          <fieldset v-else class="min-w-0 space-y-2">
            <legend class="mb-2 text-sm text-muted">
              {{ selected?.keywords.length ?? 0 }} selected · choose up to
              {{ maximum }}
            </legend>
            <div
              class="grid max-h-70 gap-1 overflow-y-auto rounded-xl border border-ink/10 p-2"
            >
              <label
                v-for="keyword in keywords(data)"
                :key="keyword.keyword"
                class="flex items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-ink/5"
              >
                <input
                  type="checkbox"
                  class="mt-1 accent-ember"
                  :checked="selected?.keywords.includes(keyword.keyword)"
                  :disabled="
                    (selected?.keywords.length ?? 0) >= maximum &&
                    !selected?.keywords.includes(keyword.keyword)
                  "
                  @change="toggle(keyword.keyword, $event)"
                />
                <span class="min-w-0 flex-1 wrap-anywhere">{{
                  keyword.keyword
                }}</span>
                <span class="shrink-0 text-muted">{{
                  keyword.volume?.toLocaleString("en-US") ?? "—"
                }}</span>
              </label>
            </div>
          </fieldset>
          <div
            v-if="listId && (position.offset || data.list?.nextOffset)"
            class="flex gap-2"
          >
            <UButton
              type="button"
              size="sm"
              variant="outline"
              :disabled="!position.offset"
              @click="move(Math.max(0, position.offset - 20))"
            >
              Previous keywords
            </UButton>
            <UButton
              type="button"
              size="sm"
              variant="outline"
              :disabled="!data.list?.nextOffset"
              @click="move(data.list?.nextOffset ?? position.offset)"
            >
              Next keywords
            </UButton>
          </div>
        </template>
      </template>
    </Query>
  </div>
</template>
