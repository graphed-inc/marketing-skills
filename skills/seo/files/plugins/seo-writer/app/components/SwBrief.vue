<script setup lang="ts">
import { useSwQuery } from "../composables/useSwQuery";
import { articleLink, webUrl } from "../utils/sw-data";

const props = defineProps<{ scope: { projectId: string; itemId: string } }>();
const briefQuery = useSwQuery("brief", () => props.scope);
</script>

<template>
  <Query :query="briefQuery" :is-empty="(data) => !data.brief">
    <template #loading><SwDocumentSkeleton section="brief" /></template>
    <template #empty>
      <GEmptyState title="This keyword needs a brief">
        <UButton :to="articleLink('queue', scope.projectId)"
          >
Open queue
</UButton
        >
      </GEmptyState>
    </template>
    <template #default="{ data }">
      <div v-if="data.brief" class="min-w-0 space-y-4">
        <GFrame
          inner-class="flex flex-wrap items-start justify-between gap-4 p-4 sm:p-6"
        >
          <div class="min-w-0 space-y-2">
            <div class="flex flex-wrap items-center gap-3">
              <GPill tone="ember">{{ data.brief.result.intent }}</GPill
              ><span class="text-sm text-muted"
                >{{
                  data.brief.result.targetWords.toLocaleString("en-US")
                }}
                target words</span
              >
            </div>
            <h2 class="text-2xl font-semibold wrap-anywhere text-highlighted">
              {{ data.keyword }}
            </h2>
            <p class="text-muted">{{ data.brief.result.angle }}</p>
            <p
              v-if="data.brief.result.refreshUrl"
              class="text-sm font-medium wrap-anywhere"
            >
              Refresh of {{ data.brief.result.refreshUrl }}
            </p>
            <SwSearchEvidence
              v-if="data.brief.result.searchConsole"
              :evidence="data.brief.result.searchConsole"
            />
          </div>
          <UButton
            :to="articleLink('draft', scope.projectId, scope.itemId)"
            variant="outline"
          >
            Open draft
          </UButton>
        </GFrame>
        <div
          class="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
        >
          <div class="min-w-0 space-y-4">
            <GFrame inner-class="space-y-3 p-4 sm:p-6">
              <h3 class="text-lg font-semibold">Outline</h3>
              <SwOutline :outline="data.brief.result.outline" />
              <h3 class="pt-2 text-lg font-semibold">Questions to answer</h3>
              <ul
                v-if="data.brief.result.questions.length"
                class="list-disc space-y-1 pl-5 text-sm"
              >
                <li
                  v-for="question in data.brief.result.questions"
                  :key="question"
                >
                  {{ question }}
                </li>
              </ul>
              <p v-else class="text-sm text-muted">
                No questions in this brief.
              </p>
              <h3 class="pt-2 text-lg font-semibold">Entities and terms</h3>
              <div class="flex flex-wrap gap-1.5">
                <GPill v-for="term in data.brief.result.terms" :key="term">
{{
                  term
                }}
</GPill
                ><span
                  v-if="!data.brief.result.terms.length"
                  class="text-sm text-muted"
                  >No entity suggestions.</span
                >
              </div>
            </GFrame>
            <GFrame inner-class="space-y-3 p-4 sm:p-6">
              <h3 class="text-lg font-semibold">Title options</h3>
              <ul class="list-disc space-y-1 pl-5 text-sm">
                <li v-for="title in data.brief.result.titles" :key="title">
                  {{ title }}
                </li>
              </ul>
              <h3 class="pt-2 text-lg font-semibold">
                Meta description options
              </h3>
              <ul class="list-disc space-y-1 pl-5 text-sm">
                <li v-for="meta in data.brief.result.metaOptions" :key="meta">
                  {{ meta }}
                </li>
              </ul>
            </GFrame>
          </div>
          <div class="min-w-0 space-y-4">
            <GFrame inner-class="space-y-4 p-4 sm:p-6">
              <SwBriefLinks
                title="Internal links to include"
                :links="data.brief.result.links.outbound"
              />
              <SwBriefLinks
                title="Pages that should link here"
                :links="data.brief.result.links.inbound"
              />
            </GFrame>
            <GFrame inner-class="space-y-3 p-4 sm:p-6">
              <h3 class="text-lg font-semibold">SERP competitors</h3>
              <ol
                v-if="data.brief.result.competitors?.length"
                class="space-y-3"
              >
                <li
                  v-for="row in data.brief.result.competitors"
                  :key="row.url"
                  class="text-sm"
                >
                  <p class="text-xs text-muted">Position {{ row.position }}</p>
                  <a
                    v-if="webUrl(row.url)"
                    :href="webUrl(row.url)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-medium wrap-anywhere text-ember-ink underline"
                    >{{ row.title || row.url }}</a
                  >
                  <p v-else class="wrap-anywhere">{{ row.title || row.url }}</p>
                  <ul
                    v-if="row.headings.length"
                    class="mt-1 list-disc space-y-1 pl-5 text-muted"
                  >
                    <li v-for="(heading, index) in row.headings" :key="index">
                      {{ heading.text }}
                    </li>
                  </ul>
                </li>
              </ol>
              <p v-else class="text-sm text-muted">
                No SERP competitors saved for this brief.
              </p>
            </GFrame>
          </div>
        </div>
      </div>
    </template>
  </Query>
</template>
