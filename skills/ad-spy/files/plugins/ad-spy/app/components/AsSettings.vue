<script setup lang="ts">
import { computed, ref } from "vue";
import { z } from "zod";
import { brand, competitorList, settings, type Settings } from "../../inputs";
import { estimateResolve } from "../../budget";
import { useAsRun } from "../composables/useAsRun";
import { estimateText } from "../utils/as-display";
import { applyMetaDefaults, lookup, type Lookup } from "../utils/as-setup";

const props = defineProps<{ config: Settings }>();
const runs = useAsRun();
const form = ref<Settings>({
  ...props.config,
  brand: { ...props.config.brand },
  competitors: props.config.competitors.map((row) => ({ ...row })),
});
const candidates = ref<Lookup>();
const resolving = ref(false);
const error = ref("");
const saved = ref(false);
const count = computed(() => form.value.competitors.length);
const resolveCost = computed(() => estimateText(estimateResolve(count.value)));
function requestResolve() {
  const result = competitorList.safeParse(form.value.competitors);
  error.value = result.success
    ? ""
    : "Enter two to six distinct competitor names and domains before resolving.";
  if (result.success) resolving.value = true;
}
async function resolve() {
  const result = competitorList.safeParse(form.value.competitors);
  if (!result.success || runs.state.busy) return;
  resolving.value = false;
  try {
    const resolved = lookup.parse(
      await runs.start("resolve-competitors", {
        confirmed: true,
        competitors: result.data,
      }),
    );
    form.value.competitors = applyMetaDefaults(result.data, resolved);
    candidates.value = resolved;
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : "Couldn’t resolve competitors.";
  }
}
async function save() {
  error.value = "";
  saved.value = false;
  const result = settings.safeParse(form.value);
  if (!result.success) {
    error.value = result.error.issues.map((issue) => issue.message).join(" · ");
    return;
  }
  if (
    !brand.safeParse(result.data.brand).success ||
    !competitorList.safeParse(result.data.competitors).success
  ) {
    error.value =
      "Enter a brand and at least two competitors with names and valid domains.";
    return;
  }
  saved.value = await runs.run(
    "save-settings",
    z.json().parse(JSON.parse(JSON.stringify(result.data))),
    ["setup", "competitors", "estimate", "gap-matrix"],
  );
}
</script>

<template>
  <form class="space-y-4" @submit.prevent="save">
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <h2 class="text-lg font-semibold">Brand</h2>
      <div class="grid gap-3 sm:grid-cols-2">
        <UFormField label="Brand name"
          >
<UInput
            v-model="form.brand.name"
            aria-label="Brand name"
            maxlength="120"
            required
            class="w-full"
        />
</UFormField>
        <UFormField label="Brand domain"
          >
<UInput
            v-model="form.brand.domain"
            aria-label="Brand domain"
            maxlength="253"
            required
            class="w-full"
        />
</UFormField>
      </div>
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-lg font-semibold">Competitor accounts</h2>
        <UButton
          type="button"
          variant="outline"
          :disabled="runs.state.busy"
          @click="requestResolve"
          >
Resolve accounts
</UButton
        >
      </div>
      <AsCompetitorFields
        v-model="form.competitors"
        :candidates="candidates?.candidates"
        show-accounts
      />
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <h2 class="text-lg font-semibold">Pull limits and schedule</h2>
      <AsPullFields :config="form" @change="form = $event" />
    </GFrame>
    <UAlert v-if="error" color="error" :title="error" />
    <p v-if="saved" role="status" class="text-sm font-medium text-success">
      Settings saved
    </p>
    <UButton type="submit" :disabled="runs.state.busy">Save settings</UButton>
    <AsConfirm
      v-if="resolving"
      title="Resolve competitor accounts"
      :cost="resolveCost"
      description="Look up Meta pages and Google advertisers for the entered competitors."
      @close="resolving = false"
      @confirm="resolve"
    />
  </form>
</template>
