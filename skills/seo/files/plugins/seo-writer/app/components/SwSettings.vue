<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useQueryState } from "#imports";
import { voice, connection, type WriterSettings } from "../../inputs";
import { useSwQuery, type SwProject } from "../composables/useSwQuery";
import { useSwRun } from "../composables/useSwRun";
import { formatEstimate } from "../utils/sw-data";

const props = defineProps<{ project: SwProject; scheduled: boolean }>();
const runs = useSwRun();
const estimate = useSwQuery("estimate", () => ({
  projectId: props.project.id,
}));
const profile = reactive({
  ...voice.parse(props.project.profile ?? {}),
  sitemapUrl: props.project.profile?.sitemapUrl ?? "",
});
const cms = ref<WriterSettings["cms"]>(
  props.project.cms === "wordpress" ? "wordpress" : "none",
);
const cmsConnection = ref(
  props.project.cms === "wordpress" ? (props.project.cmsConnection ?? "") : "",
);
const dailyDrafts = ref<number | "">(props.project.dailyDrafts);
const savedDaily = ref(props.project.dailyDrafts);
const confirming = ref(false);
const error = ref("");
const saved = ref(false);
const dailyCount = computed(() => Number(dailyDrafts.value));
const validDailyCount = computed(
  () =>
    dailyDrafts.value !== "" &&
    Number.isInteger(dailyCount.value) &&
    dailyCount.value >= 0 &&
    dailyCount.value <= 100,
);
const estimateState = useQueryState(estimate);
const costs = computed(() => {
  const state = estimateState.value;
  if (state.state !== "success" || !validDailyCount.value) return;
  const { brief, draft } = state.data;
  const format = (days: number) => {
    const count = dailyCount.value * days;
    return formatEstimate({
      credits: count * (brief.credits + draft.credits),
      toolCredits: count * (brief.toolCredits + draft.toolCredits),
      aiCredits: count * (brief.aiCredits + draft.aiCredits),
      maxCredits: count * (brief.maxCredits + draft.maxCredits),
    });
  };
  return { day: format(1), month: format(30) };
});
async function save(confirmed = false) {
  if (runs.state.busy) return;
  error.value = "";
  saved.value = false;
  const parsed = voice.safeParse({
    ...profile,
    sitemapUrl: profile.sitemapUrl.trim() || undefined,
  });
  if (!parsed.success) {
    error.value =
      "Check the profile fields and enter a valid HTTP or HTTPS sitemap URL.";
    return;
  }
  if (
    cms.value === "wordpress" &&
    !connection.safeParse(cmsConnection.value).success
  ) {
    error.value = "Enter a valid WordPress connection name.";
    return;
  }
  if (props.scheduled && !validDailyCount.value) {
    error.value = "Enter a whole number from 0 to 100 for daily drafts.";
    return;
  }
  if (props.scheduled && dailyCount.value > savedDaily.value) {
    if (!costs.value) {
      error.value = "Load the cost estimate before enabling daily drafts.";
      return;
    }
    if (!confirmed) {
      confirming.value = true;
      return;
    }
  }
  confirming.value = false;
  if (
    await runs.run(
      "save-profile",
      {
        projectId: props.project.id,
        profile: parsed.data,
        cms: cms.value,
        cmsConnection: cms.value === "none" ? "" : cmsConnection.value.trim(),
        ...(props.scheduled && dailyCount.value !== savedDaily.value
          ? { dailyDrafts: dailyCount.value }
          : {}),
        ...(confirmed ? { confirmed: true } : {}),
      },
      ["projects"],
    )
  ) {
    savedDaily.value = dailyCount.value;
    saved.value = true;
  }
}
</script>

<template>
  <form class="space-y-4" @submit.prevent="save()">
    <GFrame inner-class="space-y-4 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Writer profile</h2>
      <SwProfileFields
        v-model:brand-voice="profile.brandVoice"
        v-model:audience="profile.audience"
        v-model:cta="profile.cta"
        v-model:avoid="profile.avoid"
        v-model:sitemap-url="profile.sitemapUrl"
      />
    </GFrame>
    <div class="grid items-start gap-4 lg:grid-cols-2">
      <GFrame inner-class="space-y-4 p-4 sm:p-6">
        <h2 class="text-lg font-semibold">CMS</h2>
        <SwCmsFields v-model:cms="cms" v-model:connection="cmsConnection" />
      </GFrame>
      <GFrame inner-class="space-y-3 p-4 sm:p-6">
        <h2 class="text-lg font-semibold">Schedule</h2>
        <label class="grid max-w-40 gap-1 text-sm font-medium">
          Daily drafts
          <input
            v-model.number="dailyDrafts"
            type="number"
            min="0"
            max="100"
            step="1"
            :required="scheduled"
            :disabled="!scheduled"
            class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2 font-normal disabled:opacity-50"
          />
        </label>
        <p v-if="!scheduled" class="text-sm text-muted">
          The daily schedule runs on the default project.
        </p>
        <Query v-else :query="estimate">
          <template #loading
            >
<SkeletonText :lines="2" label="Loading schedule estimate"
          />
</template>
          <template #default="{ data }">
            <p v-if="costs" class="text-sm">
              <strong>{{ costs.day }}</strong> per day and
              <strong>{{ costs.month }}</strong> per 30 days before caching.
            </p>
            <p class="text-sm text-muted">
              Runs at 08:00 UTC within the daily credit limit of
              {{ data.dailyCreditLimit }}. Set to 0 to disable.
            </p>
          </template>
        </Query>
      </GFrame>
    </div>
    <UAlert v-if="error" color="error" :title="error" />
    <div class="flex flex-wrap items-center gap-3">
      <UButton type="submit" :loading="runs.state.busy">Save settings</UButton>
      <p v-if="saved" role="status" class="text-sm">Settings saved.</p>
    </div>
    <UModal
      v-model:open="confirming"
      title="Enable daily drafts"
      description="Confirm the estimated cost of the new schedule."
    >
      <template #body>
        <p v-if="costs">
          {{ costs.day }} per day and {{ costs.month }} per 30 days before
          caching.
        </p>
      </template>
      <template #footer>
        <UButton
          type="button"
          color="neutral"
          variant="outline"
          @click="confirming = false"
        >
          Cancel
        </UButton>
        <UButton
          type="button"
          :disabled="!costs || runs.state.busy"
          @click="save(true)"
          >
Enable daily drafts
</UButton
        >
      </template>
    </UModal>
  </form>
</template>
