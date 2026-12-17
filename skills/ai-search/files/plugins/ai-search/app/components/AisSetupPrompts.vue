<script setup lang="ts">
import { computed, ref } from "vue";
import { engine, prompt } from "../../inputs";
import { promptLines, readList } from "../utils/ais-data";

const prompts = defineModel<string>("prompts", { required: true });
const engines = defineModel<string>("engineList", { required: true });
const limit = defineModel<number>("limit", { required: true });
const saved = readList(prompt, prompts.value);
const draft = ref(saved.map(({ text }) => text).join("\n"));
const selection = computed({
  get: () => readList(engine, engines.value),
  set: (value) => {
    engines.value = JSON.stringify(value);
  },
});
function update(text: string) {
  draft.value = text;
  prompts.value = JSON.stringify(promptLines(saved, text));
}
</script>

<template>
  <div class="space-y-5">
    <UFormField
      label="Buyer prompts"
      name="prompts"
      hint="One question per line"
    >
      <UTextarea
        :model-value="draft"
        :rows="8"
        class="w-full"
        placeholder="What are the best options for…?"
        @update:model-value="update"
      />
    </UFormField>
    <AisEngineFields v-model:engines="selection" v-model:limit="limit" />
  </div>
</template>
