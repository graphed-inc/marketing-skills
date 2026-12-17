<script setup lang="ts">
import { webUrl } from "../utils/ais-data";

type Cell = string | number | null | { label: string; url: string };
defineProps<{
  title: string;
  columns: string[];
  rows?: Cell[][];
  empty?: string;
  description?: string;
}>();
</script>

<template>
  <GFrame inner-class="min-w-0 overflow-hidden">
    <h2 class="border-b border-ink/10 px-4 py-4 font-semibold sm:px-6">
      {{ title }}
    </h2>
    <SkeletonTable
      v-if="!rows"
      :columns="columns.length"
      :label="`Loading ${title.toLowerCase()}`"
    />
    <div
      v-else-if="rows.length"
      class="overflow-x-auto"
      tabindex="0"
      role="region"
      :aria-label="title"
    >
      <table class="w-full text-left text-sm">
        <thead class="bg-ink/[0.025] text-muted">
          <tr>
            <th
              v-for="column in columns"
              :key="column"
              scope="col"
              class="px-4 py-3 font-medium sm:px-6"
            >
              {{ column }}
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-ink/10">
          <tr v-for="(row, index) in rows" :key="index">
            <td
              v-for="(cell, col) in row"
              :key="col"
              class="px-4 py-3 tabular-nums sm:px-6"
              :class="
                col === 0 ? 'min-w-32 font-medium break-words' : 'min-w-20'
              "
            >
              <a
                v-if="cell && typeof cell === 'object' && webUrl(cell.url)"
                :href="webUrl(cell.url)"
                target="_blank"
                rel="noopener noreferrer"
                class="text-ember-ink underline underline-offset-2"
                >{{ cell.label }}</a
              >
              <template v-else>
                {{
                  cell && typeof cell === "object" ? cell.label : (cell ?? "—")
                }}
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <GEmptyState
      v-else
      :title="empty ?? 'No results yet'"
      :description="description"
    />
  </GFrame>
</template>
