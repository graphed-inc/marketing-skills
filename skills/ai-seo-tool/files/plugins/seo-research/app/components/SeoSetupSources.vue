<script setup lang="ts">
import { computed, watch } from "vue";
import { useQuery, useQueryState } from "#imports";
import { z } from "zod";

const props = defineProps<{ domain: string; brandTerms: string[] }>();
const site = defineModel<string>("site", { required: true });
const property = defineModel<string>("property", { required: true });
const sources = useQuery(
  "seo-research/queries/setup-sources",
  () => ({ domain: props.domain, brandTerms: props.brandTerms }),
  z.object({
    sites: z.array(z.string()),
    properties: z.array(z.object({ value: z.string(), label: z.string() })),
    suggestedSite: z.string(),
    suggestedProperty: z.string(),
  }),
  { awaitInitial: false },
);
watch(
  useQueryState(sources),
  (result) => {
    if (result.state !== "success") return;
    if (site.value === "auto") site.value = result.data.suggestedSite;
    if (property.value === "auto")
      property.value = result.data.suggestedProperty;
  },
  { immediate: true },
);
const noSource = "none";
const none = { label: "None", value: noSource };
const selectedSite = computed({
  get: () => site.value || noSource,
  set: (value: string) => {
    site.value = value === noSource ? "" : value;
  },
});
const selectedProperty = computed({
  get: () => property.value || noSource,
  set: (value: string) => {
    property.value = value === noSource ? "" : value;
  },
});
</script>

<template>
  <Query :query="sources" loading="spinner">
    <template #error="{ retry }">
      <UAlert role="alert" color="error" title="Couldn’t look up sources">
        <template #actions>
          <UButton @click="retry()">Try again</UButton>
          <UButton
            variant="outline"
            @click="
              site = '';
              property = '';
            "
          >
            Use no sources
          </UButton>
        </template>
      </UAlert>
    </template>
    <template #default="{ data }">
      <UFormField label="Search Console" name="gscSite">
        <USelect
          v-model="selectedSite"
          :items="[
            none,
            ...data.sites.map((value) => ({ value, label: value })),
          ]"
          class="w-full"
        />
      </UFormField>
      <UFormField label="Google Analytics 4" name="ga4Property">
        <USelect
          v-model="selectedProperty"
          :items="[none, ...data.properties]"
          class="w-full"
        />
      </UFormField>
      <p
        v-if="!data.sites.length || !data.properties.length"
        class="text-sm text-muted"
      >
        Connect
        {{
          !data.sites.length && !data.properties.length
            ? "Search Console and GA4"
            : !data.sites.length
              ? "Search Console"
              : "GA4"
        }}
        in Graphed to use free data from your site.
      </p>
    </template>
  </Query>
</template>
