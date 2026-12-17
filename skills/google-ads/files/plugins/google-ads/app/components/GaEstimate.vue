<script setup lang="ts">
const props = defineProps<{
  request:
    | { mode: "review"; ai: boolean }
    | { mode: "keywords"; target: string };
}>();
const estimate = useGaQuery(
  props.request.mode === "review" ? "review-estimate" : "keyword-estimate",
  (): Record<string, boolean> =>
    props.request.mode === "review" ? { ai: props.request.ai } : {},
);
</script>

<template>
  <Query :query="estimate" loading="spinner">
    <template #default="{ data }">
      <slot :label="data.label" />
    </template>
  </Query>
</template>
