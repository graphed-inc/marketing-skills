<script setup lang="ts">
import { computed } from "vue";
import type { SeoReportsQuery } from "../composables/useSeoReports";
import type { Project } from "../../projects";
import { competitorDomains } from "../../market";
import type { SeoSection } from "../utils/seo-sections";
const props = defineProps<{
  projectId: string;
  project?: Project;
  section: SeoSection;
  keywordReports: { research: SeoReportsQuery; gap: SeoReportsQuery };
}>();
const competitors = computed(() =>
  props.project
    ? competitorDomains(props.project.domain, props.project.competitors)
    : undefined,
);
</script>

<template>
  <div class="space-y-6">
    <template v-if="section === 'keywords'">
      <SeoResearchTool
        :project-id="projectId"
        :topics="project?.about"
        :reports="keywordReports.research"
        kind="keyword-research"
        title="Keyword research"
      />
      <SeoResearchTool
        :project-id="projectId"
        :competitors="competitors"
        :domain="project?.domain"
        :topics="project?.about"
        :reports="keywordReports.gap"
        kind="keyword-gap"
        title="Keyword gap"
      />
    </template>
    <template v-else-if="section === 'backlinks'">
      <SeoResearchTool
        :project-id="projectId"
        :competitors="competitors"
        kind="backlinks"
        title="Backlink profile"
      />
      <SeoResearchTool
        :project-id="projectId"
        :competitors="competitors"
        kind="link-gap"
        title="Link gap"
      />
    </template>
    <SeoResearchTool
      v-else-if="section === 'serp'"
      :project-id="projectId"
      kind="serp-check"
      title="Search results"
    />
    <SeoResearchTool
      v-else-if="section === 'audit'"
      :project-id="projectId"
      kind="site-audit"
      title="Lighthouse and crawl"
    />
    <SeoResearchTool
      v-else-if="section === 'local'"
      :project-id="projectId"
      kind="local-grid"
      title="Google Maps rankings"
    />
  </div>
</template>
