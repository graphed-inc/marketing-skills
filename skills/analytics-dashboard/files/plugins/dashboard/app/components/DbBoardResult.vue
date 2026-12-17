<script setup lang="ts">
import type { DbResult } from "../composables/useDbQuery";

defineProps<{
  data: DbResult<"board">;
  preview?: boolean;
}>();
defineEmits<{ retry: [] }>();
</script>

<template>
  <DbBoardCharts
    v-if="data.status === 'ready'"
    :data="data"
    :preview="preview"
  />
  <GEmptyState
    v-else-if="data.status === 'empty'"
    class="rounded-[14px] border border-ink/10 bg-paper"
    title="No rows in this range"
    :description="
      preview
        ? 'Go back and choose another table or metric, or check your source for recent activity.'
        : 'Pick a different period or check your source for recent activity.'
    "
  />
  <GEmptyState
    v-else-if="data.status === 'syncing'"
    title="Table not ready"
    description="The table may still be syncing or may have been removed. Check the source in Graphed and try again."
  >
    <UButton variant="outline" @click="$emit('retry')">Try again</UButton>
  </GEmptyState>
  <GEmptyState
    v-else-if="data.status === 'invalid'"
    title="Board columns changed"
    description="Edit the board to choose columns from the current table."
  />
  <GEmptyState
    v-else-if="data.status === 'missing'"
    title="Board not found"
    description="Choose another board or create a new one."
  />
  <UAlert
    v-else-if="data.status === 'unavailable'"
    role="alert"
    color="error"
    title="Warehouse unavailable"
    description="The warehouse did not answer. Try again in a moment."
  >
    <template #actions>
      <UButton variant="outline" color="error" @click="$emit('retry')">
        Try again
      </UButton>
    </template>
  </UAlert>
</template>
