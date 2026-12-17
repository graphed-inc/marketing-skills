<script setup lang="ts">
import { computed, ref } from "vue";
import { useGraphed, useNuxtApp, useSetupWizard } from "#imports";
import { formatCreditEstimate } from "../../ai-cost";
import { z } from "zod";
import { provideSeoRun } from "../composables/useSeoRun";
import { useSeoSetupRun } from "../composables/useSeoSetupRun";
import { seoLanguages, seoMarkets } from "../utils/seo-markets";
import {
  aboutSetup,
  brandSetup,
  businessCompetitors,
  firstResearchEstimate,
  setupDraftEstimate,
  setupUpdate,
  siteSetup,
  sourcesSetup,
  splitTerms,
  type SeoSetup as Setup,
} from "../../setup-shared";
import { brandTermsFor } from "../../search-console-shared";

const client = useGraphed();
const queries = useNuxtApp().$graphedQueries;
const runs = provideSeoRun();
let revision = 0;
const observedRun = z.object({
  status: z.enum(["waiting", "running", "completed", "unavailable"]),
  result: z.json().optional(),
});

const setupRun = useSeoSetupRun(async (attempt, signal) =>
  observedRun.parse(
    await client.call("seo-research/queries/setup-run", { attempt }, { signal }),
  ),
);

let researchPending = false;
function readState(result: z.input<ReturnType<typeof z.json>>) {
  const { revision: savedRevision, ...saved } = setupUpdate.parse(result);
  revision = savedRevision;
  researchPending = saved.step === "research" && Boolean(saved.pending);
  return saved;
}

const researchCompetitors = ref<string[]>();
const barrierTop = ref(5);
function availableCompetitors(values: Setup["values"]) {
  return businessCompetitors(values.domain, splitTerms(values.competitors));
}
function chosenCompetitors(values: Setup["values"]) {
  const available = availableCompetitors(values);
  const selected = researchCompetitors.value?.filter((domain) =>
    available.includes(domain),
  );
  return selected?.length ? selected : available;
}

const wizard = useSetupWizard<Setup["values"]>({
  steps: [
    {
      id: "site",
      title: "Your site",
      description: "Choose the country and language you want to rank in.",
      schema: siteSetup,
    },
    {
      id: "draft",
      title: "AI suggestions",
      progressTitle: "About and competitors",
      description:
        "Read your homepage to draft a short description, brand names and possible competitors. You can enter these yourself.",
      estimate: formatCreditEstimate(setupDraftEstimate),
      skip: true,
      async run(values, attempt) {
        const draft = z
          .object({
            about: z.string(),
            competitors: z.array(z.string()),
            brandTerms: z.array(z.string()),
            warning: z.string(),
          })
          .parse(
            await setupRun.run(attempt, () =>
              runs.start(
                "draft-setup",
                { confirmed: true, domain: values.domain, attempt },
                [],
                attempt,
              ),
            ),
          );
        return {
          about: draft.about || values.about,
          competitors: draft.competitors.length
            ? draft.competitors.join(", ")
            : values.competitors,
          brandTerms: brandTermsFor(values.domain, [
            ...splitTerms(values.brandTerms),
            ...draft.brandTerms,
          ]).join(", "),
          warning: draft.warning,
        };
      },
    },
    {
      id: "about",
      title: "About and competitors",
      description:
        "Check what you sell and who buys it. Choose two to four businesses your customers could buy from instead.",
      schema: aboutSetup,
    },
    {
      id: "sources",
      title: "Data sources",
      description:
        "Review the connected sources for this project or select None.",
      schema: sourcesSetup,
    },
    {
      id: "brand",
      title: "Brand terms",
      description:
        "Add names customers use when they search for your business. We leave these out of non-brand queries.",
      schema: brandSetup,
    },
    {
      id: "research",
      title: "First research",
      description:
        "Get site estimates, compare ranked keywords with your chosen competitors, and check page-one links for selected opportunities.",
      skip: true,
      estimate: (values) =>
        formatCreditEstimate(
          firstResearchEstimate(chosenCompetitors(values), barrierTop.value),
        ),
      async run(values, attempt) {
        await setupRun.run(attempt, () =>
          runs.start(
            "first-research",
            {
              confirmed: true,
              attempt,
              competitors: chosenCompetitors(values),
              barrierTop: barrierTop.value,
            },
            ["report", "reports"],
            attempt,
          ),
        );
      },
    },
    {
      id: "shortlist",
      title: "Shortlist",
      description:
        "Review the first keywords to pursue and choose what to explore next.",
    },
  ],
  load: async () =>
    readState(await client.call("seo-research/queries/setup", {})),
  save: async (next) => {
    // The wizard advances past research after either a run or a skip.
    if (next.step === "shortlist" && !researchPending)
      next = { ...next, step: null };
    if (next.step === "brand") {
      next = {
        ...next,
        values: {
          ...next.values,
          brandTerms: suggestedBrandTerms(next.values),
        },
      };
    }
    const saved = readState(
      await client.call("seo-research/actions/save-setup", {
        ...next,
        revision,
      }),
    );
    if (next.pending) setupRun.remember(next.pending);
    if (saved.step === null) {
      queries.removeQueries(["seo-research/queries/setup"]);
      await Promise.all(
        ["projects", "report", "ga4"].map((path) =>
          queries.invalidateQueries([`seo-research/queries/${path}`]),
        ),
      );
    }
    return saved;
  },
});
function suggestedBrandTerms(values: Setup["values"]) {
  const root = values.domain.split(".")[0]?.replaceAll("-", "") ?? "";
  const names = values.about.match(/\b[A-Z][a-z]+(?: [A-Z][a-z]+)+\b/g) ?? [];
  return brandTermsFor(values.domain, [
    ...splitTerms(values.brandTerms),
    ...names.filter((name) => name.toLowerCase().replaceAll(" ", "") === root),
  ]).join(", ");
}

const runStatus = computed(() => ({
  message: setupRun.observing.value ? "Waiting for the setup run…" : runs.state.message,
  cancellable: Boolean(runs.handle.value && runs.state.busy),
  cancelling: runs.state.cancelling,
}));
</script>

<template>
  <NuxtLayout name="dashboard" title="SEO setup">
    <div class="mx-auto max-w-4xl space-y-5">
      <GPageHeader title="SEO setup" />
      <SetupWizard
        :wizard="wizard"
        :run-status="runStatus"
        @cancel="runs.cancel"
      >
        <template #default="{ step, values }">
          <template v-if="step.id === 'site'">
            <UFormField label="Domain" name="domain">
              <UInput
                v-model="values.domain"
                placeholder="example.com"
                class="w-full"
              />
            </UFormField>
            <div class="grid gap-4 sm:grid-cols-2">
              <UFormField label="Country" name="location">
                <USelect
                  v-model="values.location"
                  :items="seoMarkets"
                  class="w-full"
                />
              </UFormField>
              <UFormField label="Language" name="language">
                <USelect
                  v-model="values.language"
                  :items="seoLanguages"
                  class="w-full"
                />
              </UFormField>
            </div>
          </template>
          <template v-else-if="step.id === 'about'">
            <UAlert v-if="values.warning" :title="values.warning" />
            <UFormField label="About this business" name="about">
              <UTextarea v-model="values.about" :rows="3" class="w-full" />
            </UFormField>
            <UFormField
              label="Competitor domains"
              name="competitors"
              hint="Separate domains with commas or new lines"
            >
              <UTextarea
                v-model="values.competitors"
                :rows="3"
                class="w-full"
              />
            </UFormField>
          </template>
          <SeoSetupSources
            v-else-if="step.id === 'sources'"
            v-model:site="values.gscSite"
            v-model:property="values.ga4Property"
            :domain="values.domain"
            :brand-terms="splitTerms(values.brandTerms)"
          />
          <UFormField
            v-else-if="step.id === 'brand'"
            label="Brand terms"
            name="brandTerms"
            hint="Separate terms with commas or new lines"
          >
            <UTextarea v-model="values.brandTerms" class="w-full" />
          </UFormField>
          <SeoFirstResearchScope
            v-else-if="step.id === 'research'"
            v-model:selected="researchCompetitors"
            v-model:barrier-top="barrierTop"
            :competitors="availableCompetitors(values)"
          />
          <SeoSetupShortlist v-else-if="step.id === 'shortlist'" />
        </template>
        <template #complete>
          <h2 class="text-xl font-semibold">Setup complete</h2>
          <UButton to="/seo">Go to SEO overview</UButton>
        </template>
      </SetupWizard>
    </div>
  </NuxtLayout>
</template>
