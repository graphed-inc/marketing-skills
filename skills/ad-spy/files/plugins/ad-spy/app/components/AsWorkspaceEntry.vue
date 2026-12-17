<script setup lang="ts">
import { useAsGaps } from "../composables/useAsGaps";
import { useAsLibrary } from "../composables/useAsLibrary";
import { useAsQuery } from "../composables/useAsQuery";
import { useAsUsage } from "../composables/useAsUsage";
import type { AsSection } from "../utils/as-display";

const { section } = defineProps<{ section: AsSection }>();
const setup = useAsQuery("setup");
const library = section.id === "library" ? useAsLibrary() : undefined;
const competitors =
  section.id === "competitors"
    ? { report: useAsQuery("competitors"), estimate: useAsQuery("estimate") }
    : undefined;
const gaps = section.id === "gaps" ? useAsGaps() : undefined;
const usage = section.id === "usage" ? useAsUsage() : undefined;
</script>

<template>
  <Suspense>
    <LazyAsWorkspace
      :section="section"
      :setup="setup"
      :library="library"
      :competitors="competitors"
      :gaps="gaps"
      :usage="usage"
    />
    <template #fallback>
      <AsWorkspaceLoading />
    </template>
  </Suspense>
</template>
