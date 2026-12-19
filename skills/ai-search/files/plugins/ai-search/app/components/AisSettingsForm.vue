<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useQueryState } from "#imports";
import { cleanDomain } from "../../market";
import { availableEngines } from "../../engines-shared";
import {
  defaultEngines,
  engine,
  updateProjectInput,
  type Project,
} from "../../inputs";
import { initialSetup, setupProject } from "../../setup";
import { useAisQuery } from "../composables/useAisQuery";
import { useAisRun } from "../composables/useAisRun";
import { formatEstimate, readList } from "../utils/ais-data";
import { keepAisEdits } from "../utils/ais-edits";

const runs = useAisRun();
const props = defineProps<{ project: Project }>();
const toFields = (data: Project) => ({
  form: {
    ...initialSetup(data, data).values,
    domain: data.domain,
    brand: data.brand,
  },
  schedule: data.schedule,
});
let last = toFields(props.project);
const form = ref({ ...last.form });
const sourceDomain = ref(props.project.domain);
const schedule = ref(last.schedule);
const error = ref("");
const done = ref(false);
watch(
  () => props.project,
  (data) => {
    const next = toFields(data);
    form.value = keepAisEdits(form.value, last.form, next.form);
    if (schedule.value === last.schedule) schedule.value = next.schedule;
    sourceDomain.value = data.domain;
    last = next;
  },
);
const selected = computed({
  get: () => readList(engine, form.value.engines),
  set: (value) => {
    form.value.engines = JSON.stringify(value);
  },
});
const active = computed(() => availableEngines(selected.value));
const estimate = useAisQuery("estimate", () => ({
  engines: active.value.length ? active.value : defaultEngines,
}));
const estimateState = useQueryState(estimate);
const costs = computed(() => {
  const state = estimateState.value;
  if (!active.value.length || state.state !== "success" || state.refreshing)
    return;
  const { credits, toolCredits, aiCredits, maxCredits } = state.data;
  const months = 52 / 12;
  return {
    weekly: formatEstimate(state.data),
    monthly: formatEstimate({
      credits: credits * months,
      toolCredits: toolCredits * months,
      aiCredits: aiCredits * months,
      maxCredits: maxCredits * months,
    }),
  };
});
async function save() {
  done.value = false;
  error.value = "";
  const submitted = { form: { ...form.value }, schedule: schedule.value };
  try {
    if (schedule.value === "weekly" && !costs.value)
      throw new Error(
        "Load the weekly estimate before enabling scheduled checks.",
      );
    const fields = setupProject(form.value);
    const input = updateProjectInput.parse({
      ...fields,
      projectId: props.project.id,
      schedule: schedule.value,
    });
    done.value = await runs.run("update-project", input, [
      "project",
      "estimate",
      "overview",
      "plan",
      "prompts",
      "traffic",
      "competitors",
      "citations",
      "facts",
      "recent-runs",
    ]);
    if (done.value) last = submitted;
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : "Settings could not be saved.";
  }
}
</script>

<template>
  <div class="max-w-4xl space-y-5">
    <form class="space-y-5" @submit.prevent="save">
      <GFrame inner-class="space-y-4 p-4 sm:p-6">
        <h2 class="font-semibold">Site and market</h2>
        <AisSiteFields
          v-model:domain="form.domain"
          v-model:location="form.location"
          v-model:language="form.language"
        />
      </GFrame>
      <GFrame inner-class="space-y-4 p-4 sm:p-6">
        <div class="space-y-1">
          <h2 class="font-semibold">Brand profile</h2>
          <p class="text-sm text-muted">
            Changing both the domain and the brand name starts a new history.
            Keep the old name as an alias if this is the same business.
          </p>
        </div>
        <AisBrandFields
          v-model:brand="form.brand"
          v-model:about="form.about"
          v-model:aliases="form.aliases"
          v-model:competitors="form.competitors"
          v-model:facts="form.facts"
          v-model:topics="form.topics"
        />
      </GFrame>
      <GFrame inner-class="space-y-4 p-4 sm:p-6">
        <h2 class="font-semibold">Data sources</h2>
        <AisSources
          v-if="cleanDomain(form.domain) === sourceDomain"
          v-model:site="form.gscSite"
          v-model:property="form.ga4Property"
          :domain="sourceDomain"
          :brand="form.brand"
        />
        <p v-else class="text-sm text-muted">Save the new domain to see its data sources.</p>
      </GFrame>
      <GFrame inner-class="space-y-5 p-4 sm:p-6">
        <h2 class="font-semibold">Checks and budget</h2>
        <AisEngineFields
          v-model:engines="selected"
          v-model:limit="form.dailyCreditLimit"
        />
        <label class="block space-y-2 text-sm font-medium">
          <span class="block">Check schedule</span>
          <select
            v-model="schedule"
            class="w-full rounded-md border border-ink/20 bg-paper px-3 py-2 text-ink sm:max-w-64"
          >
            <option value="off">Off</option>
            <option value="weekly">Weekly · Mondays at 07:00 UTC</option>
          </select>
        </label>
        <p v-if="!active.length" class="text-sm text-muted">
          Select at least one engine to estimate costs.
        </p>
        <Query v-else :query="estimate">
          <template #loading>
            <SkeletonText :lines="2" label="Loading weekly estimate" />
          </template>
          <template #default="{ refreshing }">
            <SkeletonText
              v-if="refreshing"
              :lines="2"
              label="Updating weekly estimate"
            />
            <p v-else-if="costs" class="text-sm">
              Weekly checks are estimated at
              <strong>{{ costs.weekly }}</strong> per week and
              <strong>{{ costs.monthly }}</strong> per month before caching and
              the daily limit.
            </p>
          </template>
        </Query>
      </GFrame>
      <p v-if="error" role="alert" class="text-sm text-ember-ink">
        {{ error }}
      </p>
      <p v-if="done" role="status" class="text-sm">Settings saved</p>
      <UButton
        type="submit"
        :loading="runs.state.busy"
        :disabled="schedule === 'weekly' && !costs"
      >
        Save settings
      </UButton>
    </form>
  </div>
</template>
