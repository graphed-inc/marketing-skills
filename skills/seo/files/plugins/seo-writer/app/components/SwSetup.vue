<script setup lang="ts">
import { computed, shallowRef } from "vue";
import {
  useGraphed,
  useNuxtApp,
  useQueryState,
  useRoute,
  useSetupWizard,
} from "#imports";
import { z } from "zod";
import { briefEstimate, voiceEstimate } from "../../budget";
import { setupSelection, setupState, type SetupState } from "../../setup";
import { useSwQuery } from "../composables/useSwQuery";
import { provideSwRun } from "../composables/useSwRun";
import { useSwSetupRun } from "../composables/useSwSetupRun";
import {
  articleLink,
  estimateResult,
  formatEstimate,
  setupResult,
} from "../utils/sw-data";
import { readOpportunity } from "../utils/sw-opportunity";

type Values = SetupState["values"];
const client = useGraphed();
const queryClient = useNuxtApp().$graphedQueries;
const runs = provideSwRun();
const projects = useSwQuery("projects");
const projectState = useQueryState(projects);
const opportunity = readOpportunity(useRoute().query);
const availableProjects = computed(() => {
  const state = projectState.value;
  return state.state === "success" ? state.data.projects : undefined;
});
const shape = setupState.shape.values;
const summary = shallowRef<z.output<typeof setupResult>["summary"]>(null);
const pricing = shallowRef<z.output<typeof estimateResult>>();
const runFailure = shallowRef("");
const externalRunInProgress = shallowRef(false);
const reconnectRun = shallowRef(false);
const reviewingFailure = shallowRef(false);
let revision = 0;

async function read(result: z.output<ReturnType<typeof z.json>>) {
  const {
    revision: savedRevision,
    summary: details,
    runFailure: failure,
    externalRunInProgress: externalRun,
    step,
    pending,
    values,
  } = setupResult.parse(result);
  const saved = { step, pending, values };
  if (
    saved.step === "project" &&
    !availableProjects.value?.some(({ id }) => id === saved.values.projectId)
  ) {
    saved.values.projectId =
      availableProjects.value?.[0]?.id ?? saved.values.projectId;
  }
  if (opportunity) {
    const { projectId, selection } = opportunity;
    if (
      saved.step === "project" &&
      availableProjects.value?.some(({ id }) => id === projectId)
    )
      saved.values.projectId = projectId;
    if (
      saved.step === "keywords" &&
      !saved.values.selection &&
      saved.values.projectId === projectId
    )
      saved.values.selection = JSON.stringify(selection);
  }
  if (saved.values.cms === "ghost") {
    saved.values.cms = "none";
    saved.values.cmsConnection = "";
  }
  // The wizard only exposes a paid review step once its quote has arrived.
  // Keep the previous step and quote together while a transition is in flight.
  const quote =
    (saved.step === "brief" || saved.step === "draft") &&
    !saved.pending &&
    !externalRun
      ? estimateResult.parse(
          await client.call("seo-writer/queries/estimate", {
            projectId: saved.values.projectId,
            itemId: saved.values.itemId,
          }),
        )
      : undefined;
  revision = savedRevision;
  summary.value = details;
  pricing.value = quote;
  runFailure.value = failure ?? "";
  externalRunInProgress.value = externalRun ?? false;
  reconnectRun.value = false;
  return {
    ...saved,
    step:
      saved.step === "voice" && saved.values.voiceReviewed
        ? "voice-review"
        : saved.step,
  };
}

function isConnectionError(error: Error) {
  // The SDK surfaces fetch failures directly and formats HTTP errors.
  return (
    error instanceof TypeError ||
    /^App RPC failed \(HTTP 40[13]\)$/.test(error.message)
  );
}

const setupRun = useSwSetupRun(async (attempt, signal) => {
  const readShared = async () =>
    setupResult.parse(
      await client.call("seo-writer/queries/setup", {}, { signal }),
    );
  const saved = await readShared();
  if (saved.pending !== attempt) {
    // A finished brief or draft moves setup on before anyone saves the step.
    const step = wizard.state.value?.step;
    const moved = step !== saved.step && saved.revision === revision;
    return moved
      ? { status: "completed", result: saved.values }
      : { status: "unavailable", error: saved.runFailure };
  }
  if (!saved.runId) return { status: "waiting" };
  const run = z.object({ status: z.string().nullable() }).parse(
    await client.call(
      "seo-writer/queries/run-status",
      { projectId: saved.values.projectId, runId: saved.runId },
      { signal },
    ),
  );
  return run.status === "completed"
    ? { status: "completed", result: (await readShared()).values }
    : { status: "running" };
});

async function paid(
  action: string,
  values: Values,
  attempt: string,
  item = false,
) {
  reconnectRun.value = false;
  try {
    return await setupRun.run(attempt, () =>
      runs.start(
        action,
        {
          projectId: values.projectId,
          ...(item ? { itemId: values.itemId } : {}),
          confirmed: true,
          attempt,
        },
        ["queue", "brief", "draft", "estimate"],
        attempt,
      ),
    );
  } catch (error) {
    reconnectRun.value = error instanceof Error && isConnectionError(error);
    throw error;
  }
}

const wizard = useSetupWizard<Values>({
  steps: [
    {
      id: "project",
      title: "Choose an SEO project",
      progressTitle: "Project",
      description:
        "Use the keyword research and pages from an existing SEO Research project.",
      schema: z
        .object({ projectId: shape.shape.projectId })
        .refine(
          ({ projectId }) =>
            availableProjects.value?.some(({ id }) => id === projectId),
          {
            path: ["projectId"],
            message: "Choose an active SEO Research project",
          },
        ),
    },
    {
      id: "voice",
      title: "Draft your writer voice",
      progressTitle: "Voice",
      description:
        "Read your homepage and suggest a brand voice and audience. You can enter these yourself.",
      estimate: formatEstimate(voiceEstimate),
      skip: true,
      async run(values, attempt) {
        return shape
          .pick({ brandVoice: true, audience: true, warning: true })
          .partial()
          .strip()
          .parse(await paid("draft-voice", values, attempt));
      },
    },
    {
      id: "voice-review",
      title: "Review your writer profile",
      progressTitle: "Voice",
      description:
        "Set the guidance the writer uses for briefs and article drafts.",
      schema: shape
        .pick({
          brandVoice: true,
          audience: true,
          cta: true,
          avoid: true,
          sitemapUrl: true,
        })
        .strip(),
    },
    {
      id: "cms",
      title: "Connect your CMS",
      progressTitle: "CMS",
      description:
        "Choose where reviewed drafts can be sent. You can keep drafts in Articles.",
      schema: shape
        .pick({ cms: true, cmsConnection: true })
        .strip()
        .refine(
          ({ cms, cmsConnection }) => cms === "none" || Boolean(cmsConnection),
          {
            path: ["cmsConnection"],
            message: "Enter a WordPress connection name",
          },
        ),
    },
    {
      id: "keywords",
      title: "Choose starter keywords",
      progressTitle: "Keywords",
      description:
        "Enter a keyword or choose up to five from a list or shortlist. Setup will use the first keyword for your article.",
      schema: z.object({
        selection: shape.shape.selection.refine((value) => {
          try {
            setupSelection(value);
            return true;
          } catch {
            return false;
          }
        }, "Enter a keyword or pick up to five from a list or shortlist"),
      }),
    },
    {
      id: "brief",
      title: "Write the first brief",
      progressTitle: "Brief",
      description:
        "Review search results, identify the article’s angle and prepare an outline with internal links.",
      estimate: () => formatEstimate(pricing.value?.brief ?? briefEstimate),
      async run(values, attempt) {
        return z
          .object({ briefId: z.string() })
          .parse(await paid("brief", values, attempt, true));
      },
    },
    {
      id: "draft",
      title: "Write the first draft",
      progressTitle: "Draft",
      description:
        "Write the introduction, outline sections and any FAQ in separate steps. The saved brief determines the estimate.",
      estimate: () =>
        pricing.value ? formatEstimate(pricing.value.draft) : "unavailable",
      async run(values, attempt) {
        return z
          .object({ draftId: z.string() })
          .parse(await paid("draft", values, attempt, true));
      },
    },
  ],
  async load() {
    try {
      return await read(await client.call("seo-writer/queries/setup", {}));
    } catch (error) {
      reconnectRun.value = error instanceof Error && isConnectionError(error);
      throw error;
    }
  },
  async save(next) {
    reconnectRun.value = false;
    const review = next.step === "voice-review";
    const result = await read(
      await client.call("seo-writer/actions/save-setup", {
        ...next,
        step: review ? "voice" : next.step,
        values: review ? { ...next.values, voiceReviewed: true } : next.values,
        revision,
      }),
    );
    if (next.pending) setupRun.remember(next.pending);
    if (result.step === null)
      await queryClient.invalidateQueries(["seo-writer/queries/setup"]);
    return result;
  },
});
const showRunRecovery = computed(
  () =>
    wizard.state.value?.pending &&
    !reconnectRun.value &&
    (wizard.error.value || reviewingFailure.value),
);

async function reviewFailedRun() {
  const step = wizard.state.value?.step;
  const error = wizard.error.value;
  reviewingFailure.value = true;
  try {
    if ((await wizard.clearPending()) && wizard.state.value?.step === step)
      runFailure.value = error;
  } finally {
    reviewingFailure.value = false;
  }
}

const runStatus = computed(() => ({
  message: setupRun.observing.value
    ? "Waiting for the setup run…"
    : runs.state.message,
  cancellable: Boolean(runs.handle.value && runs.state.busy),
  cancelling: runs.state.cancelling,
}));
</script>

<template>
  <NuxtLayout name="dashboard" title="SEO Writer setup">
    <div class="mx-auto max-w-4xl space-y-5">
      <GPageHeader
        title="SEO Writer setup"
        description="Prepare your writer profile and turn a keyword into an article."
      />
      <Query :query="projects" :is-empty="(data) => data.needsSeoResearch">
        <template #loading>
          <GFrame inner-class="space-y-6 p-4 sm:p-7">
            <SkeletonText :lines="4" label="Loading SEO projects" />
          </GFrame>
        </template>
        <template #empty>
          <GFrame inner-class="space-y-4 p-4 sm:p-7">
            <h2 class="text-xl font-semibold">Choose an SEO project</h2>
            <p class="text-muted">
              Set up an SEO Research project to continue.
            </p>
            <UButton to="/seo/setup">Set up SEO Research</UButton>
          </GFrame>
        </template>
        <template #default="{ data }">
          <UAlert
            v-if="runFailure"
            color="error"
            role="alert"
            :title="runFailure"
          />
          <GFrame
            v-if="externalRunInProgress || showRunRecovery"
            inner-class="space-y-4 p-4 sm:p-7"
          >
            <UAlert
              v-if="wizard.error.value"
              color="error"
              role="alert"
              :title="wizard.error.value"
            />
            <h2 class="text-xl font-semibold">
              {{ wizard.step.value?.title }}
            </h2>
            <template v-if="externalRunInProgress">
              <RunProgress message="Run in progress…" />
              <UButton
                variant="outline"
                :loading="wizard.busy.value"
                @click="wizard.load()"
              >
                Refresh progress
              </UButton>
            </template>
            <UButton
              v-else
              :loading="wizard.busy.value"
              @click="reviewFailedRun()"
            >
              Review and retry
            </UButton>
          </GFrame>
          <SetupWizard
            v-else
            :wizard="wizard"
            :run-status="runStatus"
            @cancel="runs.cancel"
          >
            <template #default="{ step, values }">
              <label
                v-if="step.id === 'project'"
                class="grid max-w-lg gap-1 text-sm font-medium"
              >
                SEO project
                <select
                  v-model="values.projectId"
                  class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2"
                >
                  <option
                    v-for="project in data.projects"
                    :key="project.id"
                    :value="project.id"
                  >
                    {{ project.name }} · {{ project.domain }}
                  </option>
                </select>
              </label>
              <template v-else-if="step.id === 'voice-review'">
                <UAlert
                  v-if="values.warning"
                  color="warning"
                  :title="values.warning"
                />
                <SwProfileFields
                  v-model:brand-voice="values.brandVoice"
                  v-model:audience="values.audience"
                  v-model:cta="values.cta"
                  v-model:avoid="values.avoid"
                  v-model:sitemap-url="values.sitemapUrl"
                />
              </template>
              <SwCmsFields
                v-else-if="step.id === 'cms'"
                v-model:cms="values.cms"
                v-model:connection="values.cmsConnection"
              />
              <UFormField v-else-if="step.id === 'keywords'" name="selection">
                <SwSetupKeywords
                  v-model="values.selection"
                  :project-id="values.projectId"
                />
              </UFormField>
              <p
                v-else-if="
                  pricing && (step.id === 'brief' || step.id === 'draft')
                "
                class="text-sm text-muted"
              >
                {{ pricing.remainingToday }} credits remaining in today’s
                budget.
              </p>
            </template>
            <template #complete>
              <h2 class="text-xl font-semibold">Setup complete</h2>
              <div v-if="summary" class="space-y-4">
                <div>
                  <h3 class="text-lg font-semibold">{{ summary.title }}</h3>
                  <p class="text-sm text-muted">
                    {{ summary.wordCount.toLocaleString("en-US") }} words ·
                    {{ summary.internalLinks }} internal links
                  </p>
                </div>
                <div>
                  <h3 class="text-base font-semibold">Brief outline</h3>
                  <SwOutline :outline="summary.outline" />
                </div>
              </div>
              <div v-if="wizard.state.value" class="flex flex-wrap gap-2">
                <UButton
                  :to="
                    articleLink('queue', wizard.state.value.values.projectId)
                  "
                  variant="outline"
                >
                  Open queue
                </UButton>
                <UButton
                  v-if="wizard.state.value.values.itemId"
                  :to="
                    articleLink(
                      'brief',
                      wizard.state.value.values.projectId,
                      wizard.state.value.values.itemId,
                    )
                  "
                  variant="outline"
                >
                  Open brief
                </UButton>
                <UButton
                  v-if="wizard.state.value.values.itemId"
                  :to="
                    articleLink(
                      'draft',
                      wizard.state.value.values.projectId,
                      wizard.state.value.values.itemId,
                    )
                  "
                >
                  Open draft
                </UButton>
              </div>
            </template>
          </SetupWizard>
        </template>
      </Query>
    </div>
  </NuxtLayout>
</template>
