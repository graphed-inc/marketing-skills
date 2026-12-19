<script setup lang="ts">
import { computed, watch } from "vue";
import { useQuery, useQueryState } from "#imports";
import { z } from "zod";

const props = defineProps<{
  domain: string;
  brandTerms: string[];
  settings?: boolean;
}>();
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
    if (site.value !== "auto" && !result.data.sites.includes(site.value))
      site.value = "";
    if (props.settings) return;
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
              if (!settings) property = '';
            "
          >
            {{ settings ? "Disconnect Search Console" : "Use no sources" }}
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
            ...(settings
              ? [
                  {
                    value: 'auto',
                    label: data.suggestedSite
                      ? 'Auto · ' + data.suggestedSite
                      : 'Auto',
                  },
                ]
              : []),
            ...data.sites.map((value) => ({ value, label: value })),
          ]"
          class="w-full"
        />
      </UFormField>
      <p
        v-if="!site || (site === 'auto' && !data.suggestedSite)"
        class="text-sm text-muted"
        role="status"
      >
        Search Console is disconnected for {{ domain }}.
        {{
          data.sites.length
            ? "Choose a matching property or continue without it."
            : "No matching property has synced. You can continue without it."
        }}
      </p>
      <UFormField
        v-if="!settings"
        label="Google Analytics 4"
        name="ga4Property"
      >
        <USelect
          v-model="selectedProperty"
          :items="[none, ...data.properties]"
          class="w-full"
        />
      </UFormField>
      <p v-if="!settings && !data.properties.length" class="text-sm text-muted">
        Connect GA4 in Graphed to use Analytics data.
      </p>
    </template>
  </Query>
</template>
