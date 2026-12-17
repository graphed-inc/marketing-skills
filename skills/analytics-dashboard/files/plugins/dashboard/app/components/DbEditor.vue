<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { BoardConfig } from "../../inputs";
import { draftBoard, type Draft } from "../../setup";

const props = defineProps<{
  initial?: BoardConfig;
  id?: string;
  defaultRange: number;
  start?: string;
  end?: string;
}>();
const emit = defineEmits<{ close: []; saved: [id: string]; deleted: [] }>();
const initial = props.initial;
const draft = ref<Draft>(
  initial
    ? {
        ...initial,
        metric: initial.measure.kind === "sum" ? initial.measure.column : "",
      }
    : { defaultRange: props.defaultRange },
);
const preview = ref<BoardConfig>();
const saving = ref(false);
const deleteConfirm = ref(false);
const error = ref("");
const actions = useDbBoards();
let attempt = "";

const parsed = computed(() => {
  const result = draftBoard(draft.value);
  if (!result.success) return;
  const config = result.data;
  if (
    initial &&
    config.schema === initial.schema &&
    config.table === initial.table
  )
    config.filters = initial.filters;
  return config;
});
watch(
  parsed,
  (config, _, onCleanup) => {
    preview.value = undefined;
    if (!config) return;
    const timer = setTimeout(() => {
      preview.value = config;
    }, 250);
    onCleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);

function updateSource(schema: string | undefined) {
  draft.value = {
    schema,
    title: draft.value.title,
    defaultRange: draft.value.defaultRange,
  };
}
function updateTable(table: string | undefined) {
  draft.value = {
    schema: draft.value.schema,
    table,
    title: draft.value.title,
    defaultRange: draft.value.defaultRange,
  };
}
async function submit() {
  if (!parsed.value || saving.value) return;
  error.value = "";
  saving.value = true;
  try {
    attempt ||= crypto.randomUUID();
    const saved = await actions.save(parsed.value, props.id, attempt);
    emit("saved", saved.id);
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : "The board could not be saved.";
  } finally {
    saving.value = false;
  }
}
watch(parsed, () => {
  attempt = "";
});

async function remove() {
  if (!props.id || saving.value) return;
  saving.value = true;
  error.value = "";
  try {
    await actions.remove(props.id);
    emit("deleted");
    await actions.refreshBoards();
  } catch (cause) {
    error.value =
      cause instanceof Error
        ? cause.message
        : "The board could not be deleted.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <GFrame inner-class="min-w-0 space-y-5 p-4 sm:p-6">
    <header class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-xl font-semibold">
        {{ id ? "Edit board" : "New board" }}
      </h2>
      <UButton color="neutral" variant="ghost" @click="$emit('close')">
        Cancel
      </UButton>
    </header>
    <form class="space-y-4" @submit.prevent="submit">
      <div class="grid gap-4 sm:grid-cols-2">
        <DbSourceField
          :model-value="draft.schema"
          @update:model-value="updateSource"
        />
        <DbTableField
          v-if="draft.schema"
          :schema="draft.schema"
          :model-value="draft.table"
          @update:model-value="updateTable"
        />
      </div>
      <DbMeasureFields
        v-if="draft.schema && draft.table"
        v-model="draft"
        :schema="draft.schema"
        :table="draft.table"
      />
      <UAlert v-if="error" color="error" role="alert" :title="error" />
      <div class="flex flex-wrap items-center gap-2">
        <UButton type="submit" :loading="saving" :disabled="!parsed">
          Save board
        </UButton>
        <UButton
          v-if="id && !deleteConfirm"
          color="error"
          variant="ghost"
          @click="deleteConfirm = true"
        >
          Delete board
        </UButton>
        <template v-if="deleteConfirm">
          <UButton
            color="error"
            variant="outline"
            :disabled="saving"
            @click="remove"
          >
            Yes, delete board
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            @click="deleteConfirm = false"
          >
            Keep board
          </UButton>
        </template>
      </div>
    </form>
    <section class="min-w-0 space-y-3 border-t border-ink/10 pt-4">
      <h3 class="font-semibold">Live preview</h3>
      <DbPreview v-if="preview" :config="preview" :start="start" :end="end" />
      <DbBoardSkeleton v-else-if="parsed" preview />
      <p v-else class="text-sm text-ink/55">
        Select a table, date column and measure to preview the board.
      </p>
    </section>
  </GFrame>
</template>
