<script setup lang="ts">
import { countries, language, type Project } from "../../inputs";

const domain = defineModel<string>("domain", { required: true });
const market = defineModel<Project["location"]>("location", { required: true });
const locale = defineModel<Project["language"]>("language", { required: true });
const regions = new Intl.DisplayNames(["en"], { type: "region" });
const languages = new Intl.DisplayNames(["en"], { type: "language" });
const markets = Object.entries(countries)
  .map(([value, code]) => ({
    value: Number(value),
    label: regions.of(code) ?? code,
  }))
  .sort((a, b) => a.label.localeCompare(b.label));
</script>

<template>
  <div class="grid gap-4 sm:grid-cols-2">
    <UFormField label="Domain" name="domain" class="sm:col-span-2">
      <UInput v-model="domain" placeholder="example.com" class="w-full" />
    </UFormField>
    <UFormField label="Country" name="location">
      <USelect v-model="market" :items="markets" class="w-full" />
    </UFormField>
    <UFormField label="Language" name="language">
      <USelect
        v-model="locale"
        :items="
          language.options.map((value) => ({
            value,
            label: languages.of(value) ?? value,
          }))
        "
        class="w-full"
      />
    </UFormField>
  </div>
</template>
