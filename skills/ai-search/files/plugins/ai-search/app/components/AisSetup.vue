<script setup lang="ts">
import { computed, shallowRef } from "vue";
import {
  useGraphed,
  useNuxtApp,
  useQueryState,
  useSetupWizard,
} from "#imports";
import { z } from "zod";
import { setupEstimates } from "../../budget";
import { competitor, prompt, siteFields, type PromptInput } from "../../inputs";
import {
  setupProject,
  setupPrompts,
  setupState,
  setupUpdate,
  type SetupState,
} from "../../setup";
import { useAisQuery } from "../composables/useAisQuery";
import { provideAisRun } from "../composables/useAisRun";
import { useAisSetupRun } from "../composables/useAisSetupRun";
import { formatEstimate, mergePrompts, readList } from "../utils/ais-data";
import { checkEstimate } from "../utils/ais-query-schemas";

type Values = SetupState["values"];
const client = useGraphed();
const queries = useNuxtApp().$graphedQueries;
const runs = provideAisRun();
const valuesSchema = setupState.shape.values;
const estimate = shallowRef<z.output<typeof checkEstimate>>();
const setupQuery = useAisQuery("setup");
const initial = useQueryState(setupQuery);
let loaded = false;
let revision = 0;
const observedRun = z.object({
  status: z.enum(["waiting", "running", "completed", "unavailable"]),
  result: z.json().optional(),
});

const setupRun = useAisSetupRun(async (attempt, signal) =>
  observedRun.parse(
    await client.call("ai-search/queries/setup-run", { attempt }, { signal }),
  ),
);

const brandDraft = valuesSchema
  .pick({
    brand: true,
    about: true,
    aliases: true,
    competitors: true,
    facts: true,
    topics: true,
    warning: true,
  })
  .partial()
  .required({ warning: true });
const promptDraft = valuesSchema.pick({ prompts: true, warning: true });
const keywordDraft = z.object({
  picks: z.array(prompt),
  budgetStopped: z.boolean(),
  warning: z.string().optional(),
});
const completion = z.object({ runId: z.string(), answered: z.number() });
const validate = (review: boolean) =>
  valuesSchema.superRefine((values, ctx) => {
    try {
      setupProject(values);
      if (review) setupPrompts(values);
    } catch (cause) {
      ctx.addIssue({
        code: "custom",
        path: [review ? "prompts" : "competitors"],
        message:
          cause instanceof Error
            ? cause.message
            : "Review these setup details.",
      });
    }
  });
function paid(action: string, attempt: string) {
  return setupRun.run(attempt, () =>
    runs.start(action, { confirmed: true, attempt }, [], attempt),
  );
}
function append(values: Values, prompts: PromptInput[]) {
  return JSON.stringify(
    mergePrompts(readList(prompt, values.prompts), prompts),
  );
}
function readState({
  revision: savedRevision,
  ...saved
}: z.output<typeof setupUpdate>) {
  revision = savedRevision;
  return saved;
}
async function loadEstimate(values: Values) {
  const priced = checkEstimate.parse(
    await client.call("ai-search/queries/estimate", {
      prompts: setupPrompts(values).filter(({ active }) => active).length,
      engines: setupProject(values).engines,
    }),
  );
  estimate.value = {
    ...priced,
    remainingToday: Math.max(0, values.dailyCreditLimit - priced.spentToday),
  };
}

const wizard = useSetupWizard<Values>({
  steps: [
    {
      id: "site",
      title: "Your site",
      progressTitle: "Site",
      description:
        "Choose the site and market you want to track in AI answers.",
      schema: z.object(siteFields),
    },
    {
      id: "brand-draft",
      title: "Draft your brand profile",
      progressTitle: "Brand",
      description:
        "Read your homepage and suggest a description, verified facts, topics and competitors. You can enter these details yourself.",
      estimate: formatEstimate(setupEstimates.brandDraft),
      skip: true,
      async run(values, attempt) {
        const draft = brandDraft.parse(await paid("draft-brand", attempt));
        return {
          brand: draft.brand || values.brand,
          about: draft.about || values.about,
          aliases: draft.aliases ?? values.aliases,
          competitors:
            draft.competitors && readList(competitor, draft.competitors).length
              ? draft.competitors
              : values.competitors,
          facts: draft.facts ?? values.facts,
          topics: draft.topics ?? values.topics,
          warning: draft.warning,
        };
      },
    },
    {
      id: "brand",
      title: "Brand and competitors",
      progressTitle: "Brand",
      description:
        "Review how AI should recognize your brand and identify claims that conflict with your facts.",
      schema: validate(false),
    },
    {
      id: "sources",
      title: "Data sources",
      progressTitle: "Sources",
      description:
        "Choose the synced Search Console and Analytics properties to use for questions and referral traffic.",
      schema: z.object({
        gscSite: valuesSchema.shape.gscSite,
        ga4Property: valuesSchema.shape.ga4Property,
      }),
    },
    {
      id: "prompts",
      title: "Write starter prompts",
      progressTitle: "Prompts",
      description:
        "Draft buyer questions from your brand topics and any Search Console questions available for your site.",
      estimate: formatEstimate(setupEstimates.writePrompts),
      skip: true,
      async run(values, attempt) {
        const draft = promptDraft.parse(await paid("write-prompts", attempt));
        return {
          prompts: append(values, readList(prompt, draft.prompts)),
          warning: draft.warning,
        };
      },
    },
    {
      id: "keywords",
      title: "Find keyword prompts",
      progressTitle: "Prompts",
      description:
        "Find additional buyer questions based on measured Google search volume. You can skip this research and use your own prompts.",
      estimate: formatEstimate(setupEstimates.keywordPrompts),
      skip: true,
      async run(values, attempt) {
        const result = keywordDraft.parse(
          await paid("keyword-prompts", attempt),
        );
        return {
          prompts: append(values, result.picks),
          warning: result.budgetStopped
            ? "Keyword research reached the daily budget. Review the prompts available so far."
            : (result.warning ?? values.warning),
        };
      },
    },
    {
      id: "prompt-review",
      title: "Review prompts and engines",
      progressTitle: "Review",
      description:
        "Edit the buyer questions, choose the engines and set a daily credit limit. Your choices determine the first check’s estimate.",
      schema: validate(true),
    },
    {
      id: "check",
      title: "Run your first check",
      progressTitle: "First check",
      description:
        "Sample your prompts on the selected engines to establish your visibility baseline.",
      estimate: () =>
        estimate.value ? formatEstimate(estimate.value) : "unavailable",
      async run(_values, attempt) {
        const result = completion.parse(await paid("first-check", attempt));
        if (!result.answered)
          throw new Error(
            "This check returned no answers. Review your daily budget and try again.",
          );
      },
    },
  ],
  async load() {
    const state = initial.value;
    if (state.state !== "success")
      throw new Error("Setup could not be loaded.");
    const saved = readState(
      loaded
        ? setupUpdate.parse(await client.call("ai-search/queries/setup", {}))
        : state.data,
    );
    loaded = true;
    if (saved.step === "check" && !saved.pending)
      await loadEstimate(saved.values);
    return saved;
  },
  async save(next) {
    if (next.step === "check" && !next.pending) await loadEstimate(next.values);
    const saved = readState(
      setupUpdate.parse(
        await client.call("ai-search/actions/save-setup", {
          ...next,
          revision,
        }),
      ),
    );
    if (next.pending) setupRun.remember(next.pending);
    if (saved.step === null)
      await queries.invalidateQueries(["ai-search/queries/setup"]);
    return saved;
  },
});
const runStatus = computed(() => ({
  message: setupRun.observing.value ? "Waiting for the setup run…" : runs.state.message,
  cancellable: Boolean(runs.handle.value && runs.state.busy),
  cancelling: runs.state.cancelling,
}));
</script>

<template>
  <NuxtLayout name="dashboard" title="AI Search setup">
    <div class="mx-auto max-w-4xl space-y-5">
      <GPageHeader
        title="AI Search setup"
        description="Set up your brand and measure how it appears in AI answers."
      />
      <Query :query="setupQuery">
        <template #loading>
          <GFrame inner-class="space-y-6 p-4 sm:p-7">
            <SkeletonText :lines="4" label="Loading setup" />
          </GFrame>
        </template>
        <template #default>
          <SetupWizard
            :wizard="wizard"
            :run-status="runStatus"
            @cancel="runs.cancel"
          >
            <template #default="{ step, values }">
              <AisSiteFields
                v-if="step.id === 'site'"
                v-model:domain="values.domain"
                v-model:location="values.location"
                v-model:language="values.language"
              />
              <template v-else-if="step.id === 'brand'">
                <UAlert
                  v-if="values.warning"
                  color="warning"
                  :title="values.warning"
                />
                <AisBrandFields
                  v-model:brand="values.brand"
                  v-model:about="values.about"
                  v-model:aliases="values.aliases"
                  v-model:competitors="values.competitors"
                  v-model:facts="values.facts"
                  v-model:topics="values.topics"
                />
              </template>
              <AisSources
                v-else-if="step.id === 'sources'"
                v-model:site="values.gscSite"
                v-model:property="values.ga4Property"
                :domain="values.domain"
                :brand="values.brand"
              />
              <template v-else-if="step.id === 'prompt-review'">
                <UAlert
                  v-if="values.warning"
                  color="warning"
                  :title="values.warning"
                />
                <AisSetupPrompts
                  v-model:prompts="values.prompts"
                  v-model:engine-list="values.engines"
                  v-model:limit="values.dailyCreditLimit"
                />
              </template>
              <p
                v-else-if="step.id === 'check' && estimate"
                class="text-sm text-muted"
              >
                {{ estimate.prompts }} active prompts.
                {{ estimate.remainingToday }} credits remaining in today’s
                budget.
              </p>
            </template>
            <template #complete>
              <h2 class="text-xl font-semibold">Setup complete</h2>
              <AisSetupSummary
                v-if="wizard.state.value?.values.checkRunId"
                :run-id="wizard.state.value.values.checkRunId"
              />
              <UButton to="/ai-search">Go to AI Search overview</UButton>
            </template>
          </SetupWizard>
        </template>
      </Query>
    </div>
  </NuxtLayout>
</template>
