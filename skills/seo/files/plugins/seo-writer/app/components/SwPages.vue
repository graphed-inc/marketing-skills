<script setup lang="ts">
import { ref } from "vue";
import { useSwQuery } from "../composables/useSwQuery";
import { articleLink, webUrl } from "../utils/sw-data";

const props = defineProps<{ projectId: string }>();
const offset = ref(0);
const inventory = useSwQuery("page-inventory", () => ({
  projectId: props.projectId,
  offset: offset.value,
}));
const labels = { sitemap: "Sitemap", gsc: "Search Console", draft: "Draft" };
</script>

<template>
  <div class="space-y-4">
    <Query :query="inventory">
      <template #loading>
        <GFrame inner-class="p-4 sm:p-5">
          <SkeletonTable :columns="3" label="Loading page inventory" />
        </GFrame>
      </template>
      <template #default="{ data, refreshing }">
        <GFrame inner-class="p-4 sm:p-5" :aria-busy="refreshing">
          <div v-if="data.pages.length" class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="border-b border-ink/10 text-muted">
                <tr>
                  <th class="py-2 pr-3">Page</th>
                  <th class="px-2 py-2">Sources</th>
                  <th class="py-2 pl-2 text-right">GSC clicks</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-ink/10">
                <tr v-for="page in data.pages" :key="page.url">
                  <td class="py-3 pr-3">
                    <div class="font-medium wrap-anywhere">
                      {{ page.title || page.url }}
                    </div>
                    <a
                      v-if="webUrl(page.url)"
                      :href="webUrl(page.url)"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="text-xs wrap-anywhere text-ember-ink underline"
                      >{{ page.url }}</a
                    >
                  </td>
                  <td class="px-2 py-3">
                    <div class="flex flex-wrap gap-1">
                      <GPill v-for="source in page.sources" :key="source">
                        {{ labels[source] }}
                      </GPill>
                    </div>
                  </td>
                  <td class="py-3 pl-2 text-right font-medium tabular-nums">
                    {{
                      page.sources.includes("gsc")
                        ? page.clicks.toLocaleString("en-US")
                        : "—"
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <GEmptyState
            v-else
            :title="
              offset ? 'No pages on this page' : 'No pages in the inventory'
            "
            :description="
              offset
                ? 'Go back to the previous page.'
                : 'Generate a brief to collect pages for internal linking.'
            "
          >
            <UButton v-if="!offset" :to="articleLink('queue', projectId)"
              >
Open queue
</UButton
            >
          </GEmptyState>
        </GFrame>
        <div v-if="offset || data.nextOffset" class="flex gap-2">
          <UButton
            variant="outline"
            :disabled="!offset"
            @click="offset = Math.max(0, offset - 50)"
          >
            Previous
          </UButton>
          <UButton
            variant="outline"
            :disabled="!data.nextOffset"
            @click="offset = data.nextOffset ?? offset"
          >
            Next
          </UButton>
        </div>
      </template>
    </Query>
  </div>
</template>
