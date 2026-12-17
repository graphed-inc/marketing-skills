<script setup lang="ts">
import { computed } from "vue";
import { z } from "zod";
import { lines, readList } from "../utils/ais-data";

const brand = defineModel<string>("brand", { required: true });
const about = defineModel<string>("about", { required: true });
const aliases = defineModel<string>("aliases", { required: true });
const competitors = defineModel<string>("competitors", { required: true });
const facts = defineModel<string>("facts", { required: true });
const topics = defineModel<string>("topics", { required: true });
const strings = z.string();
function lineValues(model: typeof aliases) {
  return computed({
    get: () => readList(strings, model.value).join("\n"),
    set: (text: string) => {
      model.value = JSON.stringify(lines(text));
    },
  });
}
const aliasText = lineValues(aliases);
const factText = lineValues(facts);
const topicText = lineValues(topics);
const rivalText = computed({
  get: () =>
    readList(z.object({ name: strings, domain: strings }), competitors.value)
      .map(({ name, domain }) => `${name ?? ""} | ${domain ?? ""}`)
      .join("\n"),
  set: (text: string) => {
    competitors.value = JSON.stringify(
      lines(text).map((line) => {
        const [name = "", domain = ""] = line.split("|");
        return { name: name.trim(), domain: domain.trim() };
      }),
    );
  },
});
</script>

<template>
  <div class="grid gap-4 sm:grid-cols-2">
    <UFormField label="Brand name" name="brand">
      <UInput v-model="brand" class="w-full" />
    </UFormField>
    <UFormField label="Brand aliases" name="aliases" hint="One per line">
      <UTextarea v-model.lazy="aliasText" :rows="2" class="w-full" />
    </UFormField>
    <UFormField label="About this business" name="about" class="sm:col-span-2">
      <UTextarea v-model="about" :rows="3" class="w-full" />
    </UFormField>
    <UFormField
      label="Competitors"
      name="competitors"
      hint="2–6, one per line as Name | domain"
      class="sm:col-span-2"
    >
      <UTextarea
        v-model.lazy="rivalText"
        :rows="3"
        placeholder="Rival Coffee | rival.example"
        class="w-full"
      />
    </UFormField>
    <UFormField label="Verified facts" name="facts" hint="One fact per line">
      <UTextarea v-model.lazy="factText" :rows="3" class="w-full" />
    </UFormField>
    <UFormField label="Topics" name="topics" hint="One topic per line">
      <UTextarea v-model.lazy="topicText" :rows="3" class="w-full" />
    </UFormField>
  </div>
</template>
