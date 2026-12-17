<script setup lang="ts">
defineProps<{ items: { label: string; count: number }[] }>();
</script>

<template>
  <ul v-if="items.length" class="flex flex-wrap gap-1.5">
    <li
      v-for="{ label, count } in items"
      :key="label"
      class="max-w-full break-words"
    >
      <GPill
        >
{{ label }} <span class="ml-1 text-muted">{{ count }}</span>
</GPill
      >
    </li>
  </ul>
  <p v-else class="text-sm text-muted">No tags yet.</p>
</template>
