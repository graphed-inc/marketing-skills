<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "#imports";
import { seoSections } from "../../utils/seo-sections";

definePageMeta({
  layout: false,
  validate: (route) =>
    seoSections.some(({ id }) => id === (route.params.section || "overview")),
});
const route = useRoute();
const section = computed(
  () =>
    seoSections.find(({ id }) => id === route.params.section) ?? seoSections[0],
);
</script>

<template>
  <SeoWorkspace :section="section.id" :title="section.label" />
</template>
