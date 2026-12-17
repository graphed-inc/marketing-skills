<script setup lang="ts">
import { computed, watch, watchEffect } from "vue";
import { navigateTo, useQuery, useQueryState, useRoute, useState } from "#imports";
import { z } from "zod";
import { useSeoRankings } from "../composables/useSeoRankings";
import { useSeoReports } from "../composables/useSeoReports";
import { provideSeoRun } from "../composables/useSeoRun";
import { defaultProjectId } from "../../inputs";
import { projectSchema } from "../../projects";
import { canOpenSeoWorkspace, setupSteps } from "../../setup-shared";
import type { SeoSection } from "../utils/seo-sections";

const props = defineProps<{ section: SeoSection; title: string }>();
const { state, handle, cancel } = provideSeoRun();
const route = useRoute();
const lastProject = useState("seo-project", () => defaultProjectId);
const routeProject = computed(() =>
  typeof route.query.project === "string" ? route.query.project : undefined,
);
const requestedProject = computed(
  () => routeProject.value || lastProject.value,
);
const setup = useQuery(
  "seo-research/queries/setup",
  { statusOnly: true },
  z.object({ step: z.enum(setupSteps).nullable() }),
  { awaitInitial: false },
);
const projects = useQuery(
  "seo-research/queries/projects",
  {},
  z.array(projectSchema),
  { awaitInitial: false },
);
const setupState = useQueryState(setup);
const projectState = useQueryState(projects, { isEmpty: () => false });
const workspaceReady = computed(
  () =>
    setupState.value.state === "success" &&
    canOpenSeoWorkspace(setupState.value.data),
);
if (import.meta.client) {
  watchEffect(() => {
    if (setupState.value.state === "success" && !workspaceReady.value)
      void navigateTo("/seo/setup", { replace: true });
  });
}

const projectId = computed({
  get() {
    const result = projectState.value;
    if (result.state !== "success") return requestedProject.value;
    return result.data.some(({ id }) => id === requestedProject.value)
      ? requestedProject.value
      : (result.data[0]?.id ?? "");
  },
  set(id: string) {
    lastProject.value = id;
    if (routeProject.value !== undefined && routeProject.value !== id)
      void navigateTo(
        { query: { ...route.query, project: id } },
        { replace: true },
      );
  },
});
if (import.meta.client) {
  watch(
    [projectId, projectState],
    ([id, result]) => {
      if (id && result.state === "success") lastProject.value = id;
    },
    { immediate: true },
  );
}

// SSR resolves the requested project against the list because it may have
// been deleted. Browser fallback can still start reads for the current selection.
const firstPaintProjectId = () =>
  (import.meta.server || routeProject.value !== undefined) &&
  projectState.value.state !== "success"
    ? undefined
    : projectId.value;
const rankings = useSeoRankings(() =>
  props.section === "rankings" ? firstPaintProjectId() : undefined,
);
const keywordProjectId = () =>
  props.section === "keywords" ? firstPaintProjectId() : undefined;
const keywordReports = {
  research: useSeoReports("keyword-research", keywordProjectId),
  gap: useSeoReports("keyword-gap", keywordProjectId),
};

const project = computed(() =>
  projectState.value.state === "success"
    ? projectState.value.data.find(({ id }) => id === projectId.value)
    : undefined,
);
const overviewSection = computed(
  () => props.section === "overview" || props.section === "report",
);
const showOverview = computed(
  () =>
    overviewSection.value &&
    (projectState.value.state !== "success" || Boolean(project.value)),
);
// Sections can fetch for the current selection before project metadata arrives.
const mountSection = computed(
  () => projectState.value.state === "loading" || Boolean(project.value),
);
const items = computed(() =>
  projectState.value.state === "success"
    ? projectState.value.data.map(({ id, name }) => ({
        label: name,
        value: id,
      }))
    : [],
);
</script>

<template>
  <NuxtLayout name="dashboard" :title="title">
    <template #actions>
      <USelect
        v-if="workspaceReady && items.length"
        v-model="projectId"
        :items="items"
        aria-label="SEO project"
      />
    </template>
    <Query :query="setup">
      <template #loading>
        <SkeletonCard label="Loading SEO workspace" />
      </template>
      <template #default />
    </Query>
    <div v-show="workspaceReady" class="space-y-6">
      <GPageHeader
        :title="title"
        :description="section === 'projects' ? undefined : project?.domain"
      />
      <UAlert
        v-if="state.error"
        color="error"
        role="alert"
        :title="state.error"
      />
      <GFrame v-if="state.message" inner-class="p-4">
        <RunProgress
          :message="state.message"
          :cancellable="Boolean(handle && state.busy)"
          :cancelling="state.cancelling"
          @cancel="cancel"
        />
      </GFrame>
      <SeoOverview
        v-if="showOverview"
        :key="projectId + section"
        :project-id="projectId"
        :project="project"
        :combined="section === 'report'"
      />
      <div
        v-if="section !== 'projects' && !overviewSection && mountSection"
        v-show="Boolean(project)"
        :key="projectId + section"
      >
        <SeoRankings
          v-if="section === 'rankings'"
          :project-id="projectId"
          :queries="rankings"
        />
        <SeoLists
          v-else-if="section === 'lists'"
          :project-id="projectId"
        />
        <SeoAnalytics
          v-else-if="section === 'ga4' || section === 'usage'"
          :project-id="projectId"
          :section="section"
        />
        <SeoResearch
          v-else
          :project-id="projectId"
          :project="project"
          :section="section"
          :keyword-reports="keywordReports"
        />
      </div>
      <Query :query="projects" :is-empty="() => false">
        <template #loading>
          <SkeletonCard v-if="!overviewSection" label="Loading projects" />
          <Spinner v-else label="Loading projects" />
        </template>
        <template #default>
          <SeoProjects
            v-if="section === 'projects'"
            :key="project?.id"
            :project="project"
            @created="projectId = $event"
          />
          <GEmptyState
            v-else-if="!project"
            title="Create a project to get started"
            description="Each project tracks one site and its competitors."
          >
            <UButton to="/seo/projects">Manage projects</UButton>
          </GEmptyState>
        </template>
      </Query>
    </div>
  </NuxtLayout>
</template>
