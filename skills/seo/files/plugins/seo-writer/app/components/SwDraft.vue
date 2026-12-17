<script setup lang="ts">
import { ref, watch } from "vue";
import { navigateTo, useRoute } from "#imports";
import {
  useSwQuery,
  type SwProject,
  type SwResult,
} from "../composables/useSwQuery";
import { useSwRun } from "../composables/useSwRun";
import { articleLink, webUrl } from "../utils/sw-data";

const props = defineProps<{
  scope: { projectId: string; itemId: string };
  version: string;
  project: SwProject;
}>();
const route = useRoute();
const runs = useSwRun();
const draftQuery = useSwQuery("draft", () => ({
  ...props.scope,
  ...(props.version ? { draftId: props.version } : {}),
}));
const raw = ref(false);
const confirm = ref(false);
const copyStatus = ref("");
watch(
  () => props.version,
  () => {
    copyStatus.value = "";
    confirm.value = false;
  },
);
function canPush(
  draft: NonNullable<SwResult<"draft">["draft"]>,
  latestId?: string,
) {
  return draft.id === latestId && !draft.remoteId;
}
async function copy(markdown: string) {
  try {
    await navigator.clipboard.writeText(markdown);
    copyStatus.value = "Markdown copied";
  } catch {
    raw.value = true;
    copyStatus.value =
      "Couldn’t copy automatically. Select the raw Markdown to copy it.";
  }
}
function selectVersion(event: Event, latestId?: string) {
  if (!(event.target instanceof HTMLSelectElement)) return;
  const version = event.target.value;
  const query = { ...route.query };
  if (version === latestId) delete query.version;
  else query.version = version;
  void navigateTo({ path: route.path, query });
}
</script>

<template>
  <Query :query="draftQuery" :is-empty="(data) => !data.draft">
    <template #loading><SwDocumentSkeleton section="draft" /></template>
    <template #empty>
      <GEmptyState
        :title="
          version
            ? 'This draft version is unavailable'
            : 'This keyword needs a draft'
        "
      >
        <UButton
          v-if="version"
          :to="articleLink('draft', scope.projectId, scope.itemId)"
          >
Open latest draft
</UButton
        >
        <UButton v-else :to="articleLink('queue', scope.projectId)"
          >
Open queue
</UButton
        >
      </GEmptyState>
    </template>
    <template #default="{ data }">
      <div v-if="data.draft" class="min-w-0 space-y-4">
        <GFrame inner-class="space-y-4 p-4 sm:p-6">
          <div class="flex flex-wrap items-center gap-2">
            <GPill tone="ember">Version {{ data.draft.version }}</GPill>
            <span class="text-sm text-muted"
              >{{ data.draft.result.wordCount.toLocaleString("en-US") }} words ·
              {{ data.draft.result.placedLinks.length }} internal links</span
            >
            <GPill v-if="data.draft.result.warnings.length" tone="ember">
              Needs review
            </GPill>
          </div>
          <UAlert
            v-if="data.draft.result.warnings.length"
            color="warning"
            title="Review these draft details"
          >
            <template #description>
              <ul class="list-disc pl-5">
                <li
                  v-for="warning in data.draft.result.warnings"
                  :key="warning"
                >
                  {{ warning }}
                </li>
              </ul>
            </template>
          </UAlert>
          <h2
            class="max-w-3xl text-2xl leading-tight font-semibold wrap-anywhere text-highlighted sm:text-3xl"
          >
            {{ data.draft.result.title }}
          </h2>
          <div class="flex flex-wrap items-end gap-2">
            <label class="grid gap-1 text-sm font-medium">
              Version history
              <select
                :value="data.draft.id"
                class="rounded-lg border border-ink/15 bg-paper px-3 py-2"
                @change="selectVersion($event, data.versions[0]?.id)"
              >
                <option
                  v-for="savedVersion in data.versions"
                  :key="savedVersion.id"
                  :value="savedVersion.id"
                >
                  Version {{ savedVersion.version }} ·
                  {{ savedVersion.createdAt.slice(0, 10) }}
                </option>
              </select>
            </label>
            <UButton
              :variant="raw ? 'soft' : 'outline'"
              :aria-pressed="raw"
              @click="raw = !raw"
            >
              {{ raw ? "Rendered Markdown" : "Raw Markdown" }}
            </UButton>
            <UButton variant="outline" @click="copy(data.draft.result.markdown)"
              >
Copy Markdown
</UButton
            >
            <UButton
              v-if="webUrl(data.draft.remoteUrl ?? '')"
              :href="webUrl(data.draft.remoteUrl ?? '')"
              target="_blank"
              rel="noopener noreferrer"
              variant="outline"
            >
              Open CMS draft
            </UButton>
            <UButton
              v-else-if="project.cms === 'wordpress' && project.cmsConnection"
              :disabled="
                !canPush(data.draft, data.versions[0]?.id) || runs.state.busy
              "
              @click="confirm = true"
            >
              Push to CMS
            </UButton>
          </div>
          <p v-if="copyStatus" role="status" class="text-sm text-muted">
            {{ copyStatus }}
          </p>
        </GFrame>
        <div
          class="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(15rem,19rem)]"
        >
          <GFrame inner-class="min-w-0 p-4 sm:p-7 lg:p-9">
            <pre
              v-if="raw"
              class="overflow-x-auto font-mono text-sm leading-6 wrap-anywhere whitespace-pre-wrap"
              >{{ data.draft.result.markdown }}</pre
            >
            <SwMarkdown v-else :source="data.draft.result.markdown" />
          </GFrame>
          <GFrame inner-class="space-y-4 p-4 sm:p-5">
            <div>
              <h3 class="font-semibold">Search snippet</h3>
              <p class="mt-1 text-sm wrap-anywhere text-muted">
                /{{ data.draft.result.slug }}
              </p>
              <p class="mt-2 text-sm">
                {{ data.draft.result.metaDescription }}
              </p>
            </div>
            <SwBriefLinks
              title="Links in this draft"
              :links="data.draft.result.placedLinks"
            />
          </GFrame>
        </div>
        <SwConfirm
          v-if="confirm"
          action="push"
          :project-id="scope.projectId"
          :item-id="scope.itemId"
          :keyword="data.draft.result.title"
          :draft-id="data.draft.id"
          @close="confirm = false"
        />
      </div>
    </template>
  </Query>
</template>
