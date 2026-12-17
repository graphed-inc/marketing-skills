<script setup lang="ts">
defineProps<{
  title: string;
  cost: string;
  ceiling?: string;
  description?: string;
  busy?: boolean;
}>();
defineEmits<{ close: []; confirm: [] }>();
</script>

<template>
  <UModal
    :open="true"
    :title="title"
    @update:open="
      (open) => {
        if (!open) $emit('close');
      }
    "
  >
    <template #body>
      <div class="space-y-3">
        <p v-if="description" class="text-muted">{{ description }}</p>
        <slot name="estimate">
          <p class="font-semibold">{{ cost }}</p>
        </slot>
        <p v-if="ceiling" class="text-sm text-muted">{{ ceiling }}</p>
        <slot />
      </div>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="$emit('close')">
        Cancel
      </UButton>
      <UButton :disabled="!cost || busy" @click="$emit('confirm')">
        Yes, run
      </UButton>
    </template>
  </UModal>
</template>
