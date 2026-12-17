<script setup lang="ts">
defineProps<{ title: string; description?: string }>();
</script>

<template>
  <section
    class="min-w-0 rounded-[14px] border border-ink/10 bg-paper px-4 pt-4 sm:px-5"
  >
    <h2 class="text-base font-semibold text-ink">{{ title }}</h2>
    <p v-if="description" class="mt-0.5 text-sm text-ink/55">
      {{ description }}
    </p>
    <slot />
  </section>
</template>
