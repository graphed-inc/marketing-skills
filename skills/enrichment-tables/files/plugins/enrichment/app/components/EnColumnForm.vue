<script setup lang="ts">
import { computed, ref } from "vue";
import { guessPresetInputs, numberCredits } from "../../demo-shared";
import { objectValue, type Column, type JsonObject } from "../../model-shared";
import { parseJson } from "../../template-shared";
import type { EnResult } from "../composables/useEnQuery";

type Draft = Pick<Column, "name" | "kind" | "config">;
type Preset = EnResult<"presets">["presets"][number];
const props = defineProps<{
  presets: Preset[];
  names: string[];
  existing?: Column;
  busy?: boolean;
}>();
const emit = defineEmits<{ save: [draft: Draft] }>();
const draft = ref<Draft | undefined>(
  props.existing
    ? {
        name: props.existing.name,
        kind: props.existing.kind,
        config: objectValue(parseJson(JSON.stringify(props.existing.config))) ?? {},
      }
    : undefined,
);
const category = computed(() => [
  ...new Set(
    props.presets
      .filter((preset) => preset.id !== "custom")
      .map((preset) => preset.category),
  ),
]);
const error = ref("");
const runIf = ref(
  typeof draft.value?.config.runIf === "string" ? draft.value.config.runIf : "",
);
const menu = [
  {
    kind: "formula",
    name: "Formula",
    desc: "Calculate a value from other columns.",
  },
  {
    kind: "waterfall",
    name: "Waterfall",
    desc: "Try providers in order and stop at the first match.",
  },
  {
    kind: "ai",
    name: "AI prompt",
    desc: "Write, classify or summarize once per row.",
  },
  {
    kind: "http",
    name: "HTTP GET",
    desc: "Read the JSON or text at a public URL.",
  },
  {
    kind: "enrich",
    name: "Custom tool",
    desc: "Enter a tool ID and its JSON body.",
  },
] satisfies { kind: Column["kind"]; name: string; desc: string }[];

const config = computed(() => draft.value?.config);
const referenceExample = computed(() => "{{" + props.names[0] + "}}");
const preset = computed(() =>
  props.presets.find(({ id }) => id === config.value?.preset),
);
const inputs = computed(() => objectValue(config.value?.inputs) ?? {});
const steps = computed(() =>
  (Array.isArray(config.value?.steps) ? config.value.steps : [])
    .map(objectValue)
    .filter((step) => step !== undefined),
);
const providers = computed(() =>
  props.presets.filter(
    (preset) => preset.kind && !["verify"].includes(preset.kind),
  ),
);
const selectProvider = ref("");
const fields = ref(
  Array.isArray(draft.value?.config.fields)
    ? draft.value.config.fields.join(", ")
    : "",
);

function choose(kind: Column["kind"], entry?: Preset) {
  error.value = "";
  runIf.value = "";
  const find = props.presets.find(({ id }) => id === "getleads_email");
  const makeStep = (entry: Preset) => ({
    preset: entry.id,
    inputs: guessPresetInputs(entry, props.names),
  });
  const config: JsonObject =
    kind === "formula"
      ? { expr: "" }
      : kind === "ai"
        ? { prompt: "", web: false }
        : kind === "http"
          ? { url: "", pick: "" }
          : kind === "waterfall"
            ? { steps: find ? [makeStep(find)] : [], verify: false }
            : entry
              ? makeStep(entry)
              : { preset: "custom", tool: "", body: "{}", pick: "" };
  draft.value = { name: entry?.name ?? "", kind, config };
}

function text(input: JsonObject | undefined, field: string) {
  const value = input?.[field];
  return typeof value === "string" ? value : "";
}
function setString(
  input: JsonObject | undefined,
  key: string,
  value: string | number,
) {
  if (input) input[key] = String(value);
}
function addProvider() {
  const found = providers.value.find(({ id }) => id === selectProvider.value);
  if (found && config.value)
    config.value.steps = [
      ...steps.value,
      { preset: found.id, inputs: guessPresetInputs(found, props.names) },
    ];
}
function moveProvider(index: number, by: number) {
  const next = [...steps.value];
  const found = next[index];
  if (!config.value || !found || (by && !next[index + by])) return;
  next.splice(index, 1);
  if (by) next.splice(index + by, 0, found);
  config.value.steps = next;
}
function save() {
  if (!draft.value) return;
  const config: JsonObject = { ...draft.value.config, runIf: runIf.value };
  if (draft.value.kind === "enrich" && config.preset === "custom") {
    const body = text(config, "body") || "{}";
    if (!objectValue(parseJson(body))) {
      error.value = "Enter a valid JSON object.";
      return;
    }
  }
  if (draft.value.kind === "ai")
    Object.assign(config, {
      fields: fields.value
        .split(",")
        .map((field) => field.trim())
        .filter(Boolean),
    });
  emit("save", { ...draft.value, config });
}
</script>

<template>
  <form v-if="draft && config" class="space-y-4" @submit.prevent="save">
    <UButton
      v-if="!existing"
      size="sm"
      color="neutral"
      variant="ghost"
      @click="draft = undefined"
      >
‹ Back to library
</UButton
    >
    <label class="block space-y-1 text-sm">
      <span class="font-medium">Column name</span>
      <UInput v-model="draft.name" class="w-full" maxlength="120" required />
    </label>
    <template v-if="draft.kind === 'formula'">
      <p v-if="config.field" class="text-sm text-muted">
        Reads a field from the source cell’s JSON.
      </p>
      <label v-else class="block space-y-1 text-sm">
        <span class="font-medium">Expression</span>
        <UTextarea
          :model-value="text(config, 'expr')"
          class="w-full font-mono"
          :rows="3"
          placeholder="domainOf({{Website}})"
          @update:model-value="setString(config, 'expr', $event)"
        />
      </label>
    </template>
    <template v-if="draft.kind === 'ai'">
      <label class="block space-y-1 text-sm">
        <span class="font-medium">Prompt</span>
        <UTextarea
          :model-value="text(config, 'prompt')"
          class="w-full"
          :rows="4"
          placeholder="Write a short first line for {{Company}}."
          required
          @update:model-value="setString(config, 'prompt', $event)"
        />
      </label>
      <label class="block space-y-1 text-sm">
        <span class="font-medium"
          >Output fields (optional, comma separated)</span
        >
        <UInput v-model="fields" class="w-full" />
      </label>
      <label class="flex gap-2 text-sm"
        ><input v-model="config.web" type="checkbox" /> Search the web before
        asking AI</label
      >
    </template>
    <template v-if="draft.kind === 'http'">
      <label class="block space-y-1 text-sm"
        ><span class="font-medium">Public URL (GET)</span
        ><UInput
          :model-value="text(config, 'url')"
          required
          class="w-full"
          placeholder="https://{{Domain}}/data.json"
          @update:model-value="setString(config, 'url', $event)"
      /></label>
      <label class="block space-y-1 text-sm"
        ><span class="font-medium">Display JSON path (optional)</span
        ><UInput
          :model-value="text(config, 'pick')"
          class="w-full"
          @update:model-value="setString(config, 'pick', $event)"
      /></label>
    </template>
    <template v-if="draft.kind === 'enrich' && config.preset === 'custom'">
      <label class="block space-y-1 text-sm"
        ><span class="font-medium">Tool ID</span
        ><UInput
          :model-value="text(config, 'tool')"
          required
          class="w-full"
          placeholder="serper:search"
          @update:model-value="setString(config, 'tool', $event)"
      /></label>
      <p class="text-sm text-muted">
        Choose a tool with an offline rate so its cost can be estimated.
      </p>
      <label class="block space-y-1 text-sm"
        ><span class="font-medium">JSON body</span
        ><UTextarea
          :model-value="text(config, 'body')"
          class="w-full font-mono"
          :rows="4"
          @update:model-value="setString(config, 'body', $event)"
      /></label>
      <label class="block space-y-1 text-sm"
        ><span class="font-medium">Display JSON path (optional)</span
        ><UInput
          :model-value="text(config, 'pick')"
          class="w-full"
          @update:model-value="setString(config, 'pick', $event)"
      /></label>
    </template>
    <template v-else-if="draft.kind === 'enrich' && preset">
      <p class="text-sm text-muted">
        {{ preset.desc }} · {{ numberCredits(preset.rate) }} credits per row
      </p>
      <label
        v-for="field in preset.inputs"
        :key="field.key"
        class="block space-y-1 text-sm"
      >
        <span class="font-medium">{{ field.label }}</span>
        <UInput
          :model-value="text(inputs, field.key)"
          :required="field.required"
          class="w-full"
          @update:model-value="setString(inputs, field.key, $event)"
        />
      </label>
    </template>
    <template v-if="draft.kind === 'waterfall'">
      <section
        v-for="(step, index) in steps"
        :key="index"
        class="space-y-3 rounded-xl border border-ink/10 p-3"
      >
        <header class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-medium"
            >{{ index + 1 }}.
            {{
              providers.find(({ id }) => id === step.preset)?.name ||
              step.preset
            }}</span
          >
          <span class="flex gap-1">
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :disabled="index === 0"
              :aria-label="`Move provider ${index + 1} up`"
              @click="moveProvider(index, -1)"
              >↑</UButton
            >
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :disabled="index === steps.length - 1"
              :aria-label="`Move provider ${index + 1} down`"
              @click="moveProvider(index, 1)"
              >↓</UButton
            >
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              @click="moveProvider(index, 0)"
              >Remove</UButton
            >
          </span>
        </header>
        <label
          v-for="field in providers.find(({ id }) => id === step.preset)
            ?.inputs"
          :key="field.key"
          class="block space-y-1 text-sm"
        >
          <span class="font-medium">{{ field.label }}</span>
          <UInput
            :model-value="text(objectValue(step.inputs), field.key)"
            class="w-full"
            @update:model-value="
              setString(objectValue(step.inputs), field.key, $event)
            "
          />
        </label>
      </section>
      <div class="flex flex-wrap gap-2">
        <select
          v-model="selectProvider"
          aria-label="Choose a provider"
          class="min-w-0 flex-1 rounded-lg border border-ink/15 bg-paper p-2 text-sm"
        >
          <option value="">Choose a provider</option>
          <option
            v-for="provider in providers"
            :key="provider.id"
            :value="provider.id"
          >
            {{ provider.name }} · {{ numberCredits(provider.rate) }} credits
          </option>
        </select>
        <UButton
          color="neutral"
          variant="outline"
          :disabled="!selectProvider || steps.length >= 12"
          @click="addProvider"
          >
Add provider
</UButton
        >
      </div>
      <label class="flex gap-2 text-sm"
        ><input v-model="config.verify" type="checkbox" /> Verify emails inside
        the waterfall</label
      >
    </template>
    <label class="block space-y-1 text-sm"
      ><span class="font-medium">Run condition (optional formula)</span
      ><UInput v-model="runIf" class="w-full"
    /></label>
    <p v-if="names.length" class="break-words text-xs text-muted">
      Reference a column with double braces, such as
      <code>{{ referenceExample }}</code
      >.
    </p>
    <p v-if="error" role="alert" class="text-error">{{ error }}</p>
    <UButton
      type="submit"
      :loading="busy"
      :disabled="draft.kind === 'waterfall' && !steps.length"
      >
{{ existing ? "Save column" : "Add column" }}
</UButton
    >
  </form>
  <div v-else class="space-y-6">
    <section class="space-y-2">
      <h3 class="font-semibold">Build a column</h3>
      <button
        v-for="item in menu"
        :key="item.kind"
        type="button"
        class="block w-full rounded-xl border border-ink/10 p-3 text-left hover:bg-ink/5"
        @click="choose(item.kind)"
      >
        <span class="block text-sm font-medium">{{ item.name }}</span>
        <span class="block text-xs text-muted">{{ item.desc }}</span>
      </button>
    </section>
    <section v-for="group in category" :key="group" class="space-y-2">
      <h3 class="font-semibold">{{ group }}</h3>
      <button
        v-for="entry in presets.filter(
          ({ category, id }) => category === group && id !== 'custom',
        )"
        :key="entry.id"
        type="button"
        class="grid w-full grid-cols-[1fr_auto] gap-x-2 rounded-xl border border-ink/10 p-3 text-left hover:bg-ink/5"
        @click="choose('enrich', entry)"
      >
        <span class="text-sm font-medium">{{ entry.name }}</span>
        <span class="text-xs text-muted"
          >{{ numberCredits(entry.rate) }} credits / row</span
        >
        <span class="col-span-full text-xs text-muted">{{ entry.desc }}</span>
      </button>
    </section>
  </div>
</template>
