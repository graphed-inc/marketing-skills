<script setup lang="ts">
import { reactive, ref } from "vue";
import { z } from "zod";
import {
  competitors as competitorDomains,
  domain,
  language,
  location,
  projectName,
  projectDetails,
} from "../../inputs";
import { cleanDomain } from "../../market";
import type { Project } from "../../projects";
import type { SeoRow } from "../utils/seo-data";
import { seoLanguages, seoMarkets } from "../utils/seo-markets";
import { useSeoRun } from "../composables/useSeoRun";

const props = defineProps<{ project?: Project }>();
const emit = defineEmits<{ created: [id: string] }>();
const { run, state: status } = useSeoRun();
const creating = ref(!props.project);
const deleting = ref(false);
const split = (text: string) =>
  text
    .split(/[,\n]/)
    .map((term) => term.trim())
    .filter(Boolean);
const schema = z.object({
  name: projectName,
  domain,
  competitors: z
    .string()
    .refine(
      (text) => competitorDomains.safeParse(split(text)).success,
      "Enter valid competitor domains",
    ),
  location,
  language,
  about: projectDetails.about,
  brandTerms: z.string().max(2000),
  gscSite: z.string().max(500),
  ga4Property: z.string().max(200),
});
const values = reactive({
  name: props.project?.name ?? "",
  domain: props.project?.domain ?? "",
  competitors: props.project?.competitors.join(", ") ?? "",
  location: props.project?.location ?? 2840,
  language: props.project?.language ?? "en",
  about: props.project?.about ?? "",
  brandTerms: props.project?.brandTerms.join(", ") ?? "",
  gscSite: props.project ? props.project.gscSite ?? "" : "auto",
  ga4Property: props.project ? props.project.ga4Property ?? "" : "auto",
});

function create() {
  creating.value = true;
  Object.assign(values, { name: "", domain: "", competitors: "" });
}

async function save(form: z.output<typeof schema>) {
  const projectId = creating.value ? crypto.randomUUID() : props.project?.id;
  if (!projectId) return;
  const { about, brandTerms, gscSite, ga4Property, ...project } = form;
  const competitors = competitorDomains.parse(split(form.competitors));
  const details: SeoRow = creating.value ? {} : {
    about,
    brandTerms: split(brandTerms),
    gscSite: gscSite.trim() || null,
    ga4Property: ga4Property.trim() || null,
  };
  if (
    await run(
      creating.value ? "create-project" : "update-project",
      { ...project, ...details, competitors, projectId },
      [
        "projects",
        "project",
        "report",
        "rankings",
        "rank-summary",
        "rank-history",
        "ga4",
      ],
    )
  ) {
    if (creating.value) emit("created", projectId);
    creating.value = false;
  }
}

async function remove() {
  if (
    props.project &&
    (await run("delete-project", { projectId: props.project.id }, ["projects"]))
  ) {
    deleting.value = false;
  }
}
</script>

<template>
  <GFrame inner-class="space-y-4 p-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">
        {{ creating ? "New project" : "Project settings" }}
      </h2>
      <UButton v-if="!creating" variant="outline" @click="create"
        >
New project
</UButton
      >
    </div>
    <GForm :schema="schema" :state="values" @submit="save">
      <UFormField label="Name" name="name"
        >
<UInput v-model="values.name" class="w-full"
      />
</UFormField>
      <UFormField label="Domain" name="domain"
        >
<UInput
          v-model="values.domain"
          class="w-full"
          placeholder="example.com"
      />
</UFormField>
      <UFormField
        label="Competitors"
        name="competitors"
        hint="Comma-separated domains"
      >
        <UInput v-model="values.competitors" class="w-full" />
      </UFormField>
      <UFormField label="Location" name="location"
        >
<USelect v-model="values.location" :items="seoMarkets"
      />
</UFormField>
      <UFormField label="Language" name="language"
        >
<USelect v-model="values.language" :items="seoLanguages"
      />
</UFormField>
      <template v-if="!creating">
        <UFormField label="About this business" name="about">
          <UTextarea v-model="values.about" class="w-full" />
        </UFormField>
        <UFormField label="Brand terms" name="brandTerms" hint="Comma-separated names">
          <UInput v-model="values.brandTerms" class="w-full" />
        </UFormField>
        <SeoSetupSources
          v-if="project && cleanDomain(values.domain) === project.domain"
          v-model:site="values.gscSite"
          v-model:property="values.ga4Property"
          :domain="project.domain"
          :brand-terms="project.brandTerms"
          settings
        />
        <p v-else class="text-sm text-muted">
          Save the new domain to see its Search Console properties.
        </p>
        <UFormField label="GA4 property" name="ga4Property" hint="Enter the property, auto for discovery, or leave blank for none">
          <UInput v-model="values.ga4Property" class="w-full" />
        </UFormField>
      </template>
      <div class="flex flex-wrap gap-3">
        <UButton type="submit" :disabled="status.busy">
{{
          creating ? "Create project" : "Save project"
        }}
</UButton>
        <UButton
          v-if="!creating"
          color="error"
          variant="ghost"
          :disabled="status.busy"
          @click="deleting = true"
          >
Delete project
</UButton
        >
      </div>
    </GForm>
    <UModal
      v-model:open="deleting"
      title="Delete this project?"
      description="Its SEO data and scheduled checks will be removed from the workspace."
    >
      <template #footer>
        <UButton variant="ghost" @click="deleting = false"
          >
Keep project
</UButton
        >
        <UButton color="error" :loading="status.busy" @click="remove"
          >
Delete project
</UButton
        >
      </template>
    </UModal>
  </GFrame>
</template>
