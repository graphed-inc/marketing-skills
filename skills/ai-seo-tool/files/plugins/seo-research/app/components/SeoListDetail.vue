<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useQuery, useQueryState } from "#imports";
import { z } from "zod";
import { formatCreditEstimate } from "../../ai-cost";
import {
  listCompetitorEstimate,
  listRefreshEstimate,
} from "../../setup-shared";
import { competitors } from "../../inputs";
import {
  listRefreshKeywordCap,
  removeListKeywordsInput,
} from "../../lists-shared";
import { useArticleLink } from "../composables/useArticleLink";
import { useSeoRun } from "../composables/useSeoRun";
import {
  asRow,
  asRows,
  jsonObject,
  savedReport,
  type SeoRow,
} from "../utils/seo-data";

const props = defineProps<{ listId: string; projectId: string }>();
const scope = { projectId: props.projectId, listId: props.listId };
const { run, state } = useSeoRun();
const articleLink = useArticleLink();
const keywordArticle =
  articleLink &&
  (({ keyword, volume, kd }: SeoRow) =>
    typeof keyword === "string"
      ? articleLink({
          ...scope,
          keyword,
          source: "list",
          evidence: {
            volume: typeof volume === "number" ? volume : null,
            kd: typeof kd === "number" ? kd : null,
          },
        })
      : undefined);
const list = useQuery(
  "seo-research/queries/keyword-list",
  scope,
  jsonObject.nullable(),
  { awaitInitial: false },
);
const suggestions = useQuery(
  "seo-research/queries/reports",
  {
    projectId: props.projectId,
    listId: props.listId,
    kind: "list-competitors",
    limit: 1,
  },
  z.array(savedReport),
  { awaitInitial: false, ssr: false },
);
const listState = useQueryState(list);
const keywords = computed(() =>
  listState.value.state === "success"
    ? asRows(listState.value.data.keywords)
    : [],
);
const refreshCost = computed(() =>
  formatCreditEstimate(listRefreshEstimate(keywords.value.length)),
);
const competitorCost = formatCreditEstimate(listCompetitorEstimate);
const selected = ref<string[]>([]);
const deleting = ref(false);
const split = (input: string) =>
  input
    .split(/[,\n]/)
    .map((word) => word.trim())
    .filter(Boolean);
const terms = removeListKeywordsInput.shape.keywords;
const keywordSchema = z.object({
  keywords: z
    .string()
    .refine(
      (text) => terms.safeParse(split(text)).success,
      "Enter between 1 and 5,000 valid keywords",
    ),
});
const competitorSchema = z.object({
  competitors: z
    .string()
    .refine(
      (text) => competitors.safeParse(split(text)).success,
      "Enter valid competitor domains",
    ),
});
const form = reactive({ keywords: "", competitors: "" });
const invalidate = ["keyword-lists", "keyword-list", "reports"];
async function add(input: z.output<typeof keywordSchema>) {
  if (
    await run(
      "add-list-keywords",
      { ...scope, keywords: terms.parse(split(input.keywords)) },
      invalidate,
    )
  )
    form.keywords = "";
}
async function attach(input: z.output<typeof competitorSchema>) {
  await run(
    "attach-list-competitors",
    { ...scope, competitors: competitors.parse(split(input.competitors)) },
    invalidate,
  );
}
async function remove() {
  if (
    await run(
      "remove-list-keywords",
      { ...scope, keywords: selected.value },
      invalidate,
    )
  )
    selected.value = [];
}
</script>

<template>
  <div class="space-y-5">
    <Query :query="list">
      <template #loading>
        <SkeletonCard :lines="5" />
        <SkeletonTable :columns="4" />
      </template>
      <template #empty>
        <GEmptyState
          title="Keyword list unavailable"
          description="Select another keyword list."
        />
      </template>
      <template #default="{ data }">
        <GFrame inner-class="space-y-4 p-5">
          <h2 class="text-lg font-semibold">{{ data.name }}</h2>
          <GForm
            :schema="keywordSchema"
            :state="{ keywords: form.keywords }"
            @submit="add"
          >
            <UFormField label="New keywords" name="keywords">
              <UTextarea v-model="form.keywords" class="w-full" />
            </UFormField>
            <UButton type="submit" :disabled="state.busy">Add to list</UButton>
          </GForm>
          <GForm
            :schema="competitorSchema"
            :state="{ competitors: form.competitors }"
            @submit="attach"
          >
            <UFormField
              label="Competitor domains"
              name="competitors"
              hint="Comma-separated"
            >
              <UInput v-model="form.competitors" placeholder="rival.example" />
            </UFormField>
            <UButton type="submit" variant="outline" :disabled="state.busy">
              Save competitors
            </UButton>
          </GForm>
          <p v-if="Array.isArray(data.competitors) && data.competitors.length">
            Competitors · {{ data.competitors.join(", ") }}
          </p>
          <div class="flex flex-wrap gap-3">
            <UButton
              variant="outline"
              :disabled="state.busy || !keywords.length"
              @click="run('refresh-list', scope, invalidate)"
            >
              Refresh metrics · {{ refreshCost }}
            </UButton>
            <UButton
              variant="outline"
              :disabled="state.busy || !keywords.length"
              @click="run('list-competitors', scope, invalidate)"
            >
              Find competitors · {{ competitorCost }}
            </UButton>
            <UButton
              variant="ghost"
              color="error"
              :disabled="state.busy"
              @click="deleting = true"
            >
              Delete list
            </UButton>
          </div>
          <p
            v-if="keywords.length > listRefreshKeywordCap"
            class="text-sm text-muted"
          >
            Refresh covers the {{ listRefreshKeywordCap }} keywords with the
            highest search volume and skips {{ keywords.length - listRefreshKeywordCap }}.
          </p>
        </GFrame>
        <SeoTable
          title="Saved keywords"
          :rows="keywords"
          :fields="['keyword', 'volume', 'kd', 'cpc', 'intent', 'avgRd']"
          :article="keywordArticle"
        />
        <div v-if="keywords.length" class="flex flex-wrap gap-3">
          <USelect
            v-model="selected"
            multiple
            :items="keywords.map(({ keyword }) => String(keyword))"
            placeholder="Select keywords"
            aria-label="Keywords to remove"
          />
          <UButton
            variant="ghost"
            color="error"
            :disabled="state.busy || !selected.length"
            @click="remove"
          >
            Remove selected
          </UButton>
        </div>
        <Query :query="suggestions" loading="spinner">
          <template #empty />
          <template #default="{ data: suggestionsData }">
            <SeoTable
              title="Suggested competitors"
              :rows="asRows(asRow(suggestionsData[0]?.result).domains)"
            />
          </template>
        </Query>
      </template>
    </Query>
    <UModal
      v-model:open="deleting"
      title="Delete this list?"
      description="This removes the list and its saved keywords."
    >
      <template #footer>
        <UButton variant="ghost" @click="deleting = false">Keep list</UButton>
        <UButton
          color="error"
          :loading="state.busy"
          @click="run('delete-list', scope, invalidate)"
        >
          Delete list
        </UButton>
      </template>
    </UModal>
  </div>
</template>
