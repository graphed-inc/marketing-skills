<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { draftStatuses } from "../../domain-shared";
import { obQuerySchemas, type ObCampaign } from "../composables/useObQuery";

const props = defineProps<{ campaigns: ObCampaign[] }>();
const route = useRoute();
const campaignId = ref(
  typeof route.query.campaign === "string" ? route.query.campaign : "",
);
const page = ref(0);
const search = ref("");
const status = ref("");
const selected = ref("");
const notices = ref("");
const request = computed(() => ({
  page: page.value,
  search: search.value,
  ...(campaignId.value ? { campaignId: campaignId.value } : {}),
  ...(status.value ? { status: status.value } : {}),
}));
watch([campaignId, search, status], () => {
  page.value = 0;
  selected.value = "";
});
const active = computed(() =>
  props.campaigns.find(({ id }) => id === campaignId.value),
);
const threads = useObQuery("unibox", obQuerySchemas.unibox, request);
const { quote, busy, error, estimate, reset, run } = useObRun();
watch(campaignId, reset);
const date = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const dateLabel = (value: string) =>
  Number.isNaN(Date.parse(value)) ? "" : date.format(new Date(value));

async function quoteBatch() {
  notices.value = "";
  await estimate(
    "start-draft-batch",
    campaignId.value
      ? { campaignId: campaignId.value, count: 20 }
      : { count: 20 },
    { count: 20 },
  );
}

const refreshThreads = () => threads.refetch().catch(() => undefined);

async function draftBatch() {
  if (!(await run())) return;
  notices.value = "Batch finished. Review the resulting drafts in Unibox.";
  await refreshThreads();
}
</script>

<template>
  <div class="space-y-4">
    <div class="space-y-4" :class="{ 'hidden lg:block': selected }">
      <ObModeBanner v-if="active" :name="active.name" :mode="active.mode" />
      <div class="flex flex-wrap items-end gap-3">
        <div class="w-full sm:max-w-56">
          <UFormField label="Search threads">
            <UInput
              v-model="search"
              icon="i-lucide-search"
              placeholder="Subject or email"
              class="w-full"
            />
          </UFormField>
        </div>
        <ObCampaignSelect
          v-model="campaignId"
          all
          :campaigns="campaigns"
          class="max-w-52"
        />
        <label class="flex flex-col gap-1 text-sm font-medium">
          Draft status
          <select
            v-model="status"
            class="h-9 rounded-lg border border-ink/15 bg-paper px-3 focus-visible:outline-2 focus-visible:outline-ember"
          >
            <option value="">All statuses</option>
            <option v-for="item in draftStatuses" :key="item" :value="item">
              {{ item }}
            </option>
          </select>
        </label>
        <UButton
          class="sm:ml-auto"
          icon="i-lucide-sparkles"
          variant="outline"
          :loading="busy"
          @click="quoteBatch"
        >
          Draft batch
        </UButton>
      </div>
      <ObAiGate :label="quote" :busy="busy" @run="draftBatch" @cancel="reset" />
      <UAlert v-if="error" color="error" :title="error" />
      <p v-if="notices" role="status" class="text-sm text-success">
        {{ notices }}
      </p>
    </div>

    <GFrame inner-class="overflow-hidden">
      <div
        class="grid min-w-0 lg:min-h-[34rem] lg:grid-cols-[minmax(17rem,0.85fr)_minmax(0,1.6fr)]"
      >
        <section
          aria-label="Threads"
          class="min-w-0 border-ink/10 lg:border-r"
          :class="{ 'hidden lg:block': selected }"
        >
          <header
            class="flex items-center justify-between gap-2 border-b border-ink/10 bg-ink/2 px-4 py-3"
          >
            <h2 class="text-sm font-semibold">Threads</h2>
            <span class="text-xs text-ink/65">Page {{ page + 1 }}</span>
          </header>
          <Query :query="threads">
            <template #loading><ObUniboxSkeleton /></template>
            <template #default="{ data: inbox, refreshing }">
              <div
                v-if="inbox.rows.length"
                :aria-busy="refreshing"
                class="max-h-[30rem] divide-y divide-ink/10 overflow-y-auto"
              >
                <button
                  v-for="row in inbox.rows"
                  :key="row.threadId"
                  type="button"
                  class="block w-full min-w-0 border-l-2 border-transparent px-4 py-3 text-left hover:bg-ink/3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ember"
                  :class="{
                    'border-l-ember bg-ember/8': selected === row.threadId,
                  }"
                  :aria-pressed="selected === row.threadId"
                  @click="selected = row.threadId"
                >
                  <span class="flex items-center justify-between gap-2">
                    <span class="truncate text-sm font-semibold">{{
                      row.name
                    }}</span>
                    <span class="shrink-0 text-xs text-ink/55">{{
                      dateLabel(row.timestamp)
                    }}</span>
                  </span>
                  <span class="mt-1 block truncate text-sm text-ink/85">{{
                    row.subject || "(No subject)"
                  }}</span>
                  <span class="mt-1 block truncate text-xs text-ink/65">{{
                    row.body
                  }}</span>
                  <span
                    v-if="row.guard || row.status"
                    class="mt-1 block truncate text-xs font-medium"
                    :class="row.guard ? 'text-ember-ink' : 'text-success'"
                  >
                    {{ row.guard || row.status }}
                  </span>
                </button>
              </div>
              <GEmptyState
                v-else
                :title="
                  search || campaignId || status
                    ? 'No matching threads'
                    : 'No threads yet'
                "
                :description="
                  search || campaignId || status
                    ? 'Adjust your filters to find more threads.'
                    : 'Sync Instantly from Campaigns to load recent mail.'
                "
              >
                <UButton
                  v-if="!search && !campaignId && !status && page === 0"
                  to="/outbound"
                  variant="outline"
                >
                  Open Campaigns
                </UButton>
              </GEmptyState>
              <div
                v-if="inbox.hasMore || page > 0"
                class="flex justify-between gap-2 border-t border-ink/10 p-3"
              >
                <UButton
                  size="sm"
                  variant="ghost"
                  :disabled="page === 0"
                  @click="
                    page--;
                    selected = '';
                  "
                >
                  Previous
                </UButton>
                <UButton
                  size="sm"
                  variant="ghost"
                  :disabled="!inbox.hasMore"
                  @click="
                    page++;
                    selected = '';
                  "
                >
                  Next
                </UButton>
              </div>
            </template>
          </Query>
        </section>
        <ObThread
          v-if="selected"
          :id="selected"
          :key="selected"
          :campaigns="campaigns"
          @close="selected = ''"
          @changed="refreshThreads"
        />
        <div v-else class="hidden place-items-center bg-ink/2 p-6 lg:grid">
          <GEmptyState
            title="Select a thread"
            description="Read the conversation and review its draft here."
          />
        </div>
      </div>
    </GFrame>
  </div>
</template>
