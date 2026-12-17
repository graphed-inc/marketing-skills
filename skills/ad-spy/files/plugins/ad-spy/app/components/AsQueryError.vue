<script setup lang="ts">
defineProps<{ title: string }>();
defineEmits<{ retry: [] }>();
</script>

<template>
  <UAlert color="error" :title="title">
    <template #actions>
      <UButton variant="outline" @click="$emit('retry')">Try again</UButton>
    </template>
  </UAlert>
</template>
