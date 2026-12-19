<script setup lang="ts">
import { computed, watch } from "vue";
import { navigateTo, useQueryState, useRoute } from "#imports";
import { useSwQuery } from "../composables/useSwQuery";
import { provideSwRun } from "../composables/useSwRun";
import { articleLink, swSections, type SwSection } from "../utils/sw-data";
import { readOpportunity } from "../utils/sw-opportunity";

const props = defineProps<{ section: SwSection }>();
const runs = provideSwRun();
const route = useRoute();
const setup = useSwQuery("setup");
const projects = useSwQuery("projects");
const setupState = useQueryState(setup);
const projectsState = useQueryState(projects);
const opportunity = computed(() => readOpportunity(route.query));
watch(
  setupState,
  (state) => {
    if (state.state === "success" && state.data.step)
      void navigateTo(
        {
          path: "/articles/setup",
          query: opportunity.value ? route.query : {},
        },
        { replace: true },
      );
  },
  { immediate: true },
);

const project = computed(() => {
  const saved = setupState.value;
  const available = projectsState.value;
  if (saved.state !== "success" || available.state !== "success") return;
  const { projects, defaultProjectId } = available.data;
  if (typeof route.query.project === "string")
    return projects.find(({ id }) => id === route.query.project);
  return (
    projects.find(({ id }) => id === saved.data.values.projectId) ??
    projects.find(({ id }) => id === defaultProjectId) ??
    projects[0]
  );
});
const selectedItem = computed(() =>
  typeof route.query.item === "string" ? route.query.item : "",
);
function changeProject(event: Event) {
  if (event.target instanceof HTMLSelectElement)
    void navigateTo(articleLink(props.section.id, event.target.value));
}
</script>

<template>
  <NuxtLayout name="dashboard" title="Articles">
    <div class="mx-auto min-w-0 max-w-7xl space-y-5">
      <Query :query="setup">
        <template #loading><SwWorkspaceSkeleton :section="section" /></template>
        <template #default="{ data: saved }">
          <Query v-if="saved.step === null" :query="projects">
            <template #loading
              >
<SwWorkspaceSkeleton :section="section"
            />
</template>
            <template #default="{ data }">
              <template v-if="project">
                <nav
                  aria-label="SEO Writer sections"
                  class="grid grid-cols-3 gap-x-2 border-b border-ink/10 sm:flex sm:flex-wrap"
                >
                  <NuxtLink
                    v-for="item in swSections"
                    :key="item.id"
                    :to="
                      articleLink(
                        item.id,
                        project.id,
                        ['brief', 'draft'].includes(item.id)
                          ? selectedItem
                          : undefined,
                      )
                    "
                    :aria-current="section.id === item.id ? 'page' : undefined"
                    class="border-b-2 px-2 py-2.5 text-center text-sm font-medium hover:text-ink sm:px-4"
                    :class="
                      section.id === item.id
                        ? 'border-ember text-highlighted'
                        : 'border-transparent text-muted'
                    "
                  >
                    {{ item.label }}
                  </NuxtLink>
                </nav>
                <GPageHeader
                  :title="section.label"
                  :description="section.description"
                >
                  <template #actions>
                    <label class="flex flex-wrap items-center gap-2 text-sm">
                      <span class="text-muted">Project</span>
                      <select
                        class="max-w-full rounded-lg border border-ink/15 bg-paper px-3 py-2"
                        :value="project.id"
                        @change="changeProject"
                      >
                        <option
                          v-for="option in data.projects"
                          :key="option.id"
                          :value="option.id"
                        >
                          {{ option.name }}
                        </option>
                      </select>
                    </label>
                  </template>
                </GPageHeader>
                <UAlert
                  v-if="runs.state.error"
                  color="error"
                  :title="runs.state.error"
                />
                <GFrame v-if="runs.state.busy" inner-class="p-4">
                  <RunProgress
                    :message="runs.state.message"
                    :cancellable="Boolean(runs.handle.value)"
                    :cancelling="runs.state.cancelling"
                    @cancel="runs.cancel"
                  />
                </GFrame>
                <div :key="`${section.id}:${project.id}`">
                  <template v-if="section.id === 'queue'">
                    <SwOpportunity
                      v-if="opportunity"
                      :key="JSON.stringify(opportunity)"
                      :opportunity="opportunity"
                      class="mb-5"
                    />
                    <SwQueue :project="project" />
                  </template>
                  <SwArticleDetail
                    v-else-if="section.id === 'brief' || section.id === 'draft'"
                    :section="section.id"
                    :project="project"
                    :item="selectedItem"
                  />
                  <SwPages
                    v-else-if="section.id === 'pages'"
                    :project-id="project.id"
                  />
                  <SwUsage
                    v-else-if="section.id === 'usage'"
                    :project-id="project.id"
                  />
                  <SwSettings
                    v-else
                    :project="project"
                    :scheduled="data.defaultProjectId === project.id"
                  />
                </div>
              </template>
              <GEmptyState
                v-else-if="data.needsSeoResearch"
                title="No active SEO projects"
                description="Create a project in SEO Research to start writing articles."
              >
                <UButton to="/seo/setup">Set up SEO Research</UButton>
              </GEmptyState>
              <GEmptyState
                v-else
                title="This SEO project is unavailable"
                description="Open Articles and choose an active project."
              >
                <UButton to="/articles">Open Articles</UButton>
              </GEmptyState>
            </template>
          </Query>
          <SwWorkspaceSkeleton v-else :section="section" />
        </template>
      </Query>
    </div>
  </NuxtLayout>
</template>
