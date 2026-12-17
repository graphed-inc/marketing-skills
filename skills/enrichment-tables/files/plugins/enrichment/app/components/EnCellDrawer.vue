<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { display, leafPaths } from "../../template-shared";

const props = defineProps<{
  sheetId: string;
  rowId: string;
  columnId: string;
  columnName: string;
}>();
const emit = defineEmits<{ promote: [path: string, name: string] }>();
const cell = useEnQuery(
  "cell",
  computed(() => ({
    sheetId: props.sheetId,
    rowId: props.rowId,
    columnId: props.columnId,
  })),
);
const state = useQueryState(cell);
const fieldPath = ref("");
const fieldName = ref("");
watch(fieldPath, (path) => {
  const current = state.value;
  const field =
    current.state === "success"
      ? leafPaths(current.data.result).find((entry) => entry.path === path)
      : undefined;
  fieldName.value = field?.label.split(".").at(-1) || "Result";
});
</script>

<template>
  <div class="space-y-5">
    <Query :query="cell">
      <template #loading>
        <div
          class="space-y-5"
          role="status"
          aria-label="Loading cell result"
          aria-busy="true"
        >
          <SkeletonText :lines="2" class="w-52" decorative />
          <SkeletonText
            :lines="3"
            class="rounded-xl border border-ink/10 p-3"
            decorative
          />
          <div class="flex flex-wrap items-end gap-2">
            <div
              v-for="field in 2"
              :key="field"
              class="min-w-0 flex-1 space-y-1"
            >
              <Skeleton class="h-5 w-20" decorative />
              <Skeleton class="h-8 w-full" decorative />
            </div>
            <Skeleton class="h-8 w-28" decorative />
          </div>
          <SkeletonText
            :lines="4"
            class="rounded-xl border border-ink/10 p-3"
            decorative
          />
        </div>
      </template>
      <template #empty>
        <GEmptyState
          title="This cell has no result yet"
          description="Use the column options to run this column on the row."
        />
      </template>
      <template #default="{ data }">
        <header class="space-y-1">
          <p class="text-sm text-muted">{{ columnName }}</p>
          <p class="break-all text-lg font-semibold">
            {{
              data.value ||
              (data.status === "not-found" ? "Not found" : "No value")
            }}
          </p>
          <p v-if="data.error" class="text-error">{{ data.error }}</p>
        </header>
        <dl
          v-if="leafPaths(data.result).length"
          class="divide-y divide-ink/10 rounded-xl border border-ink/10"
        >
          <div
            v-for="field in leafPaths(data.result)"
            :key="field.path"
            class="grid min-w-0 grid-cols-[1fr_auto] items-center gap-3 p-3"
          >
            <div class="min-w-0">
              <dt class="break-all font-mono text-xs text-muted">
                {{ field.label }}
              </dt>
              <dd class="truncate text-sm">
                {{ display(field.value) || "Empty" }}
              </dd>
            </div>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :aria-label="`Add ${field.label} as column`"
              @click="emit('promote', field.path, field.label.slice(0, 120))"
            >
              Add as column
            </UButton>
          </div>
        </dl>
        <form
          class="flex flex-wrap items-end gap-2"
          @submit.prevent="emit('promote', fieldPath, fieldName)"
        >
          <label class="min-w-0 flex-1 text-sm">
            <span>JSON path</span>
            <UInput
              v-model="fieldPath"
              class="mt-1 w-full"
              placeholder="results.0.email"
            />
          </label>
          <label class="min-w-0 flex-1 text-sm">
            <span>Column name</span>
            <UInput v-model="fieldName" class="mt-1 w-full" maxlength="120" />
          </label>
          <UButton type="submit" :disabled="!fieldPath || !fieldName">
            Add as column
          </UButton>
        </form>
        <details open class="rounded-xl border border-ink/10 bg-ink/[0.02] p-3">
          <summary class="cursor-pointer font-medium">Full JSON</summary>
          <pre
            class="mt-3 overflow-auto whitespace-pre-wrap break-all text-xs"
            >{{ JSON.stringify(data.result, null, 2) }}</pre
          >
        </details>
      </template>
    </Query>
  </div>
</template>
