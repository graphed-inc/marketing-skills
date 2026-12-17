<script setup lang="ts">
import { reactive, ref } from "vue";
import type { JsonObject } from "../../model-shared";
import { display } from "../../template-shared";

const props = defineProps<{
  names: string[];
  input?: JsonObject;
  busy?: boolean;
}>();
const emit = defineEmits<{ save: [input: JsonObject] }>();
const names = ref(
  props.names.length ? [...props.names] : ["First name", "Last name", "Domain"],
);
const values = reactive<Record<string, string>>(
  Object.fromEntries(
    names.value.map((name) => [name, display(props.input?.[name], 20_000)]),
  ),
);
const extraName = ref("");

function addField() {
  const name = extraName.value.trim();
  if (name && !names.value.includes(name)) names.value.push(name);
  extraName.value = "";
}
function save() {
  addField();
  const merged = Object.fromEntries(
    names.value.map((name) => {
      const prior = props.input?.[name];
      return [
        name,
        prior !== undefined && display(prior, 20_000) === values[name]
          ? prior
          : (values[name] ?? ""),
      ];
    }),
  );
  emit("save", merged);
}
</script>

<template>
  <form class="space-y-4" @submit.prevent="save">
    <div class="grid gap-3 sm:grid-cols-2">
      <label v-for="name in names" :key="name" class="block space-y-1 text-sm"
        ><span>{{ name }}</span
        ><UInput v-model="values[name]" class="w-full"
      /></label>
    </div>
    <div class="flex items-end gap-2">
      <label class="min-w-0 flex-1 text-sm"
        ><span>New input field</span
        ><UInput v-model="extraName" class="mt-1 w-full" maxlength="120"
      /></label>
      <UButton
        color="neutral"
        variant="outline"
        :disabled="!extraName.trim()"
        @click="addField"
        >
Add field
</UButton
      >
    </div>
    <UButton type="submit" :loading="busy">
{{
      input ? "Save row" : "Add row"
    }}
</UButton>
  </form>
</template>
