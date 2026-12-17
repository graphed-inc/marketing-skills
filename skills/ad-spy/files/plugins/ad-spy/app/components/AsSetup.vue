<script setup lang="ts">
import { computed, shallowRef } from "vue";
import {
  useGraphed,
  useNuxtApp,
  useQueryState,
  useSetupWizard,
} from "#imports";
import { z } from "zod";
import { brandDraftEstimate, estimateResolve } from "../../budget";
import {
  brand,
  competitor,
  domain,
  draftSettings,
  label,
  listingEnabled,
  platform,
  type Competitor,
  type Settings,
} from "../../inputs";
import { setupSettings, setupUpdate, type SetupState } from "../../setup";
import { useAsQuery, type AsJson, type AsResult } from "../composables/useAsQuery";
import { provideAsRun } from "../composables/useAsRun";
import { useAsSetupRun } from "../composables/useAsSetupRun";
import { estimateText } from "../utils/as-display";
import {
  applyMetaDefaults,
  emptyCompetitor,
  encodedCompetitors,
  lookup,
} from "../utils/as-setup";

type Values = {
  brandDomain: string;
  brandName: string;
  category: string;
  competitorsJson: string;
  lookupJson: string;
  platformsJson: string;
  adsPerPull: number;
  maxMetaPages: number;
  transcripts: boolean;
  dailyPull: boolean;
  dailyCreditLimit: number;
  exa: boolean;
};

const client = useGraphed();
const queries = useNuxtApp().$graphedQueries;
const runs = provideAsRun();
const setupKey = ["ad-spy/queries/setup", "{}"];
const setup = useAsQuery("setup");
const setupQueryState = useQueryState(setup);
const pullDraft = shallowRef<Settings>();
const rebuildNeeds = shallowRef(false);
const savedRebuildNeeds = shallowRef(false);
const pullSettings = computed(() => draftSettings.safeParse(pullDraft.value));
const estimate = useAsQuery("estimate", (): AsJson => {
  const config = pullSettings.value;
  if (config.success) return { setup: true, draft: config.data };
  return rebuildNeeds.value === savedRebuildNeeds.value
    ? {}
    : { rebuildNeeds: rebuildNeeds.value };
});
const estimateState = useQueryState(estimate);
let saved: z.output<typeof setupUpdate> | undefined;
const list = z.array(competitor);
const platformList = z.array(platform).min(1, "Choose at least one platform");
const wireState = setupUpdate.strip();
const completedPull = z.object({
  observedListings: z
    .number()
    .positive(
      "The Run did not read any listings. Review the selected accounts and remaining credits.",
    ),
});

const editableCompetitors = z.array(
  competitor.extend({ name: z.string(), domain: z.string() }),
);
function readCompetitors(value: Values) {
  return editableCompetitors.parse(JSON.parse(value.competitorsJson));
}
function updateCompetitors(values: Values, rows: Competitor[]) {
  values.competitorsJson = JSON.stringify(rows);
  if (saved?.step === "pull") pullDraft.value = fields(values);
}
function fields(values: Values): Settings {
  return {
    brand: { name: values.brandName, domain: values.brandDomain },
    competitors: readCompetitors(values),
    platforms: z.array(platform).parse(JSON.parse(values.platformsJson)),
    adsPerPull: values.adsPerPull,
    maxMetaPages: values.maxMetaPages,
    transcripts: values.transcripts,
    dailyPull: values.dailyPull,
    dailyCreditLimit: values.dailyCreditLimit,
  };
}
function updateFields(values: Values, config: Settings) {
  Object.assign(values, {
    platformsJson: JSON.stringify(config.platforms),
    adsPerPull: config.adsPerPull,
    maxMetaPages: config.maxMetaPages,
    transcripts: config.transcripts,
    dailyPull: config.dailyPull,
    dailyCreditLimit: config.dailyCreditLimit,
  });
  if (saved?.step === "pull") pullDraft.value = fields(values);
}
function matches(values: Values) {
  return values.lookupJson
    ? lookup.parse(JSON.parse(values.lookupJson)).candidates
    : undefined;
}
function readState(
  result: AsResult<"setup"> | z.output<ReturnType<typeof z.json>>,
) {
  const stored = wireState.parse(result);
  saved = stored;
  const { values } = stored;
  savedRebuildNeeds.value = values.rebuildNeeds;
  rebuildNeeds.value = values.rebuildNeeds;
  pullDraft.value = stored.step === "pull" ? setupSettings(values) : undefined;
  const step =
    stored.step === "done"
      ? null
      : stored.pending && stored.step === "competitors"
        ? "resolve"
        : (values.reviewStage ?? stored.step);
  return {
    step,
    pending: stored.pending,
    values: {
      brandName: values.brand.name,
      brandDomain: values.brand.domain,
      category: values.category,
      competitorsJson: JSON.stringify(values.competitors),
      lookupJson: values.lookupJson,
      platformsJson: JSON.stringify(values.platforms),
      adsPerPull: values.adsPerPull,
      maxMetaPages: values.maxMetaPages,
      transcripts: values.transcripts,
      dailyPull: values.dailyPull,
      dailyCreditLimit: values.dailyCreditLimit,
      exa: values.exa,
    },
  };
}
function wireStep(step: string | null): SetupState["step"] {
  if (step === "brand-review") return "brand";
  if (step === "resolve" || step === "account-review") return "competitors";
  return z
    .enum(["brand", "competitors", "platforms", "pull", "research", "done"])
    .parse(step ?? "done");
}
const sharedRun = z.object({
  pending: z.string().optional(),
  attemptRun: z
    .object({
      status: z.string(),
      result: z.json(),
      error: z.string().nullable(),
    })
    .nullable(),
});
const setupRun = useAsSetupRun(async (attempt, signal) => {
  const { pending, attemptRun } = sharedRun.parse(
    await client.call(
      "ad-spy/queries/setup",
      { includeAttempt: true },
      { signal },
    ),
  );
  if (pending !== attempt) return { status: "unavailable" };
  if (!attemptRun) return { status: "waiting" };
  const { status, result, error } = attemptRun;
  return status === "running" || status === "completed"
    ? { status, result }
    : { status: "unavailable", error };
});
function paid(action: string, attempt: string, extra = {}) {
  return setupRun.run(attempt, () =>
    runs.start(action, { confirmed: true, attempt, ...extra }, [], attempt),
  );
}
const capFields = z
  .object({
    competitorsJson: encodedCompetitors,
    platformsJson: z
      .string()
      .refine(
        (value) => platformList.safeParse(JSON.parse(value)).success,
        "Choose at least one platform",
      ),
    adsPerPull: z.number().int().min(1).max(50),
    maxMetaPages: z.number().int().min(1).max(50),
    dailyCreditLimit: z.number().int().min(1).max(100_000),
    transcripts: z.boolean(),
    dailyPull: z.boolean(),
    exa: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const selected = platformList.safeParse(JSON.parse(values.platformsJson));
    const rivals = list.safeParse(JSON.parse(values.competitorsJson));
    if (
      selected.success &&
      rivals.success &&
      selected.data.every((item) => item === "meta") &&
      !rivals.data.some((company) => listingEnabled("meta", company))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["platformsJson"],
        message:
          "Select a Meta page for at least one competitor or choose another platform.",
      });
    }
  });
function reviewedEstimate(step: "pull" | "research") {
  if (step === "pull" && !pullSettings.value.success) return "unavailable";
  const state = estimateState.value;
  if (
    state.state === "loading" ||
    (state.state === "success" && state.refreshing)
  )
    return "loading…";
  return state.state === "success"
    ? estimateText(state.data[step])
    : "unavailable";
}
const wizard = useSetupWizard<Values>({
  steps: [
    {
      id: "brand",
      title: "Draft your brand",
      progressTitle: "Brand",
      description:
        "Read your homepage for a suggested brand name and category. You can also enter these yourself.",
      schema: z.object({ brandDomain: domain }),
      estimate: estimateText(brandDraftEstimate),
      skip: true,
      async run(_values, attempt) {
        const draft = z
          .object({ brand, category: label })
          .parse(await paid("draft-brand", attempt));
        return {
          brandDomain: draft.brand.domain,
          brandName: draft.brand.name,
          category: draft.category,
        };
      },
    },
    {
      id: "brand-review",
      title: "Review your brand",
      progressTitle: "Brand",
      description: "Check the name and domain used to ground the research.",
      schema: z.object({
        brandDomain: domain,
        brandName: label,
        category: z.string().trim().max(120),
      }),
    },
    {
      id: "competitors",
      title: "Find competitor accounts",
      progressTitle: "Competitors",
      description: "Add two to six direct competitors by name and domain.",
      schema: z.object({ competitorsJson: encodedCompetitors }),
    },
    {
      id: "resolve",
      title: "Resolve competitor accounts",
      progressTitle: "Competitors",
      description:
        "Search the Meta and Google ad libraries for each competitor.",
      estimate: (values) =>
        estimateText(estimateResolve(readCompetitors(values).length)),
      skip: true,
      async run(values, attempt) {
        const result = lookup.parse(await paid("resolve-competitors", attempt));
        return {
          lookupJson: JSON.stringify(result),
          competitorsJson: JSON.stringify(
            applyMetaDefaults(readCompetitors(values), result),
          ),
        };
      },
    },
    {
      id: "account-review",
      title: "Review matched accounts",
      progressTitle: "Competitors",
      description:
        "Select the Meta pages to pull for each competitor. Google can use the domain and LinkedIn can use the company name.",
      schema: z.object({ competitorsJson: encodedCompetitors }),
    },
    {
      id: "platforms",
      title: "Choose platforms and limits",
      progressTitle: "Platforms",
      description:
        "Set per-pull limits and review the cost of the daily schedule.",
      schema: capFields,
    },
    {
      id: "pull",
      title: "Run your first pull",
      progressTitle: "First pull",
      description:
        "Read competitor ad libraries, save new ads, and tag their messaging.",
      schema: capFields,
      estimate: () => reviewedEstimate("pull"),
      async run(_values, attempt) {
        completedPull.parse(await paid("pull", attempt));
      },
    },
    {
      id: "research",
      title: "Research buyer needs",
      progressTitle: "Research",
      description:
        "Sample customer language and compare it with the competitor creative you pulled.",
      estimate: () => reviewedEstimate("research"),
      skip: true,
      async run(values, attempt) {
        try {
          await paid("research", attempt, {
            exa: values.exa,
            rebuildNeeds: rebuildNeeds.value,
          });
        } finally {
          await estimate.refetch().catch(() => undefined);
        }
      },
    },
  ],
  async load() {
    const cached = queries.cache.get<AsResult<"setup">>(setupKey);
    if (!cached) throw new Error("Setup query is unavailable.");
    const state = setupQueryState.value;
    const data = state.state === "success" && !cached.isStale()
      ? state.data
      : await cached.fetch();
    const result = readState(data);
    if (result.step === "research")
      await estimate.refetch().catch(() => undefined);
    return result;
  },
  async save(next) {
    if (!saved) throw new Error("Load setup before saving.");
    const previousStep = saved.step;
    const step = wireStep(next.step);
    const cost = estimateState.value;
    if (
      (step === "pull" || step === "research") &&
      next.pending &&
      (cost.state !== "success" ||
        cost.refreshing ||
        (step === "pull" && !pullSettings.value.success))
    )
      throw new Error(
        `Wait for the updated ${step} estimate before confirming.`,
      );
    const reviewStage =
      next.step === "brand-review" ||
      next.step === "resolve" ||
      next.step === "account-review"
        ? next.step
        : null;
    const config = setupSettings({
      ...saved.values,
      ...fields(next.values),
      category: next.values.category,
      exa: next.values.exa,
    });
    const input = {
      step,
      revision: saved.revision,
      ...(next.pending ? { pending: next.pending } : {}),
      values: {
        ...saved.values,
        ...config,
        category: next.values.category,
        exa: next.values.exa,
        rebuildNeeds: rebuildNeeds.value,
        reviewStage,
        lookupJson: next.values.lookupJson,
      },
    };
    const result = readState(
      await client.call(
        "ad-spy/actions/save-setup",
        z.json().parse(JSON.parse(JSON.stringify(input))),
      ),
    );
    if (next.pending) setupRun.remember(next.pending);
    await queries.invalidateQueries(setupKey);
    if (result.step === null)
      await queries.invalidateQueries(["ad-spy/queries/setup-summary"]);
    if (result.step === "research" && previousStep !== "research")
      await estimate.refetch().catch(() => undefined);
    return result;
  },
});
const runStatus = computed(() => ({
  message: setupRun.observing.value
    ? "Waiting for the setup run…"
    : runs.state.message,
  cancellable: Boolean(runs.handle.value && runs.state.busy),
  cancelling: runs.state.cancelling,
}));
</script>

<template>
  <NuxtLayout name="dashboard" title="Ad spy setup">
    <div class="mx-auto max-w-4xl space-y-5">
      <GPageHeader
        title="Ad spy setup"
        description="Choose the competitors to track and build your first creative library."
      />
      <SetupWizard
        :wizard="wizard"
        :run-status="runStatus"
        @cancel="runs.cancel"
      >
        <template #default="{ step, values }">
          <template v-if="step.id === 'brand' || step.id === 'brand-review'">
            <UFormField label="Brand domain" name="brandDomain">
              <UInput
                v-model="values.brandDomain"
                maxlength="253"
                placeholder="example.com"
                class="w-full"
              />
            </UFormField>
            <template v-if="step.id === 'brand-review'">
              <UFormField label="Brand name" name="brandName">
                <UInput
                  v-model="values.brandName"
                  maxlength="120"
                  class="w-full"
                />
              </UFormField>
              <UFormField label="Product category" name="category">
                <UInput
                  v-model="values.category"
                  maxlength="120"
                  class="w-full"
                />
              </UFormField>
            </template>
          </template>
          <template
            v-else-if="
              step.id === 'competitors' || step.id === 'account-review'
            "
          >
            <UFormField name="competitorsJson">
              <AsCompetitorFields
                :model-value="
                  readCompetitors(values).length
                    ? readCompetitors(values)
                    : [emptyCompetitor(), emptyCompetitor()]
                "
                :candidates="matches(values)"
                :show-accounts="step.id === 'account-review'"
                :lock-identity="step.id === 'account-review'"
                @update:model-value="updateCompetitors(values, $event)"
              />
            </UFormField>
          </template>
          <ul v-else-if="step.id === 'resolve'" class="space-y-1 text-sm">
            <li
              v-for="company in readCompetitors(values)"
              :key="company.domain"
            >
              {{ company.name }} · {{ company.domain }}
            </li>
          </ul>
          <template v-else-if="step.id === 'platforms' || step.id === 'pull'">
            <UFormField name="platformsJson">
              <AsPullFields
                :config="fields(values)"
                @change="updateFields(values, $event)"
              >
                <template v-if="step.id === 'pull'" #estimate>
                  <p v-if="!pullSettings.success" class="text-sm text-muted">
                    Enter valid pull limits and competitor details to see the
                    updated estimate.
                  </p>
                  <Query v-else :query="estimate">
                    <template #loading>
                      <SkeletonText :lines="4" label="Loading pull estimate" />
                    </template>
                    <template #error="{ retry }">
                      <AsQueryError
                        title="Couldn’t load the pull estimate"
                        @retry="retry()"
                      />
                    </template>
                    <template #default="{ data }">
                      <AsQuietEstimate
                        :estimate="data.quietPull"
                        :daily-credit-limit="values.dailyCreditLimit"
                      />
                    </template>
                  </Query>
                </template>
              </AsPullFields>
            </UFormField>
            <details class="rounded-lg border border-ink/10 p-3">
              <summary class="cursor-pointer text-sm font-medium">
                {{
                  step.id === "pull"
                    ? "Edit competitors and accounts"
                    : "Edit competitor account IDs"
                }}
              </summary>
              <UFormField name="competitorsJson" class="mt-3">
                <AsCompetitorFields
                  :model-value="readCompetitors(values)"
                  :candidates="matches(values)"
                  show-accounts
                  :lock-identity="step.id === 'platforms'"
                  @update:model-value="updateCompetitors(values, $event)"
                />
              </UFormField>
            </details>
            <UCheckbox
              v-if="step.id === 'platforms'"
              v-model="values.exa"
              label="Include an Exa web search in setup research"
            />
          </template>
          <template v-else-if="step.id === 'research'">
            <UCheckbox
              v-model="rebuildNeeds"
              :disabled="Boolean(saved?.pending)"
              label="Rebuild needs"
            />
            <Query :query="estimate">
              <template #loading>
                <Skeleton label="Loading research estimate" class="h-5 w-48" />
              </template>
              <template #error="{ retry }">
                <AsQueryError
                  title="Couldn’t load the research estimate"
                  @retry="retry()"
                />
              </template>
              <template #default="{ data }">
                <p v-if="data.research.exaCalls" class="text-sm text-muted">
                  Includes one Exa web search.
                </p>
              </template>
            </Query>
          </template>
        </template>
        <template #complete>
          <AsSetupSummary
            :competitor-count="saved?.values.competitors.length ?? 0"
          />
        </template>
      </SetupWizard>
    </div>
  </NuxtLayout>
</template>
