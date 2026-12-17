<script setup lang="ts">
import { computed } from "vue";
import { useAisQuery, type AisResult } from "../composables/useAisQuery";

const props = defineProps<{ domain: string; brand: string }>();
const site = defineModel<string>("site", { required: true });
const property = defineModel<string>("property", { required: true });
const sources = useAisQuery("setup-sources", () => ({
  domain: props.domain,
  brand: props.brand,
}));
const noneValue = "none";
const none = { value: noneValue, label: "None" };
const selectedSite = computed({
  get: () => site.value || noneValue,
  set: (value: string) => {
    site.value = value === noneValue ? "" : value;
  },
});
const selectedProperty = computed({
  get: () => property.value || noneValue,
  set: (value: string) => {
    property.value = value === noneValue ? "" : value;
  },
});
const siteItems = (saved: AisResult<"setup-sources">) => {
  const sites = [
    ...new Set([
      ...saved.sites,
      ...(site.value && site.value !== "auto" ? [site.value] : []),
    ]),
  ];
  return [
    none,
    {
      value: "auto",
      label: saved.suggestedSite ? `Auto · ${saved.suggestedSite}` : "Auto",
    },
    ...sites.map((value) => ({ value, label: value })),
  ];
};
const gaItems = (saved: AisResult<"setup-sources">) => {
  const items = [...saved.properties];
  if (
    property.value &&
    property.value !== "auto" &&
    !items.some(({ value }) => value === property.value)
  )
    items.push({ value: property.value, label: property.value });
  return [
    none,
    {
      value: "auto",
      label: saved.suggestedProperty
        ? `Auto · ${saved.suggestedProperty}`
        : "Auto",
    },
    ...items,
  ];
};
</script>

<template>
  <Query :query="sources">
    <template #loading>
      <div class="grid gap-4 sm:grid-cols-2">
        <UFormField label="Search Console">
          <Skeleton class="h-8 w-full" label="Loading Search Console sites" />
        </UFormField>
        <UFormField label="Google Analytics 4">
          <Skeleton class="h-8 w-full" label="Loading Analytics properties" />
        </UFormField>
      </div>
    </template>
    <template #default="{ data }">
      <div class="space-y-4">
        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField label="Search Console" name="gscSite">
            <USelect
              v-model="selectedSite"
              :items="siteItems(data)"
              value-key="value"
              class="w-full"
            />
          </UFormField>
          <UFormField label="Google Analytics 4" name="ga4Property">
            <USelect
              v-model="selectedProperty"
              :items="gaItems(data)"
              value-key="value"
              class="w-full"
            />
          </UFormField>
        </div>
        <p
          v-if="!data.sites.length || !data.properties.length"
          class="text-sm text-muted"
        >
          {{
            !data.sites.length && !data.properties.length
              ? "No synced Search Console sites or Analytics properties were found."
              : !data.sites.length
                ? "No synced Search Console sites were found."
                : "No synced Analytics properties were found."
          }}
          Open Sources in Graphed to connect the missing source. Return once its
          data has synced, or choose None to continue without it.
        </p>
      </div>
    </template>
  </Query>
</template>
