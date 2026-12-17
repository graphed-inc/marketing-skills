<script setup lang="ts">
import { computed, provide, ref } from "vue";
import { onNuxtReady, useNuxtApp, useRoute } from "#imports";
import { asWorkspaceQueriesReady } from "../../composables/useAsQuery";
import { adSpySections } from "../../utils/as-display";

definePageMeta({
  layout: false,
  validate: (route) =>
    adSpySections.some(({ id }) => id === (route.params.section || "library")),
});
const nuxt = useNuxtApp();
// Keep fallback data from changing the view before the lazy workspace hydrates.
const ready = ref(
  !import.meta.client || !nuxt.payload.serverRendered || !nuxt.isHydrating,
);
provide(asWorkspaceQueriesReady, ready);
if (!ready.value) {
  onNuxtReady(() => {
    ready.value = true;
  });
}

const route = useRoute();
const section = computed(
  () =>
    adSpySections.find(({ id }) => id === route.params.section) ??
    adSpySections[0],
);
</script>

<template>
  <AsWorkspaceEntry :key="section.id" :section="section" />
</template>
