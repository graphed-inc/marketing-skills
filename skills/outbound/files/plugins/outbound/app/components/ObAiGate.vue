<script setup lang="ts">
defineProps<{ label: string; busy: boolean }>();
defineEmits<{ run: []; cancel: [] }>();
</script>

<template>
  <div
    v-if="label"
    class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ember/30 bg-ember/8 p-3"
    role="group"
    aria-label="Confirm AI cost"
  >
    <p class="text-sm font-medium">{{ label }}</p>
    <div class="flex gap-2">
      <UButton
        color="neutral"
        variant="ghost"
        :disabled="busy"
        @click="$emit('cancel')"
        >
Cancel
</UButton
      >
      <UButton :loading="busy" @click="$emit('run')">Yes, run</UButton>
    </div>
  </div>
</template>
