<script setup lang="ts">
const route = useRoute();
const id = computed(() =>
  typeof route.params.id === "string" ? route.params.id : "",
);
</script>

<template>
  <NuxtLayout name="dashboard" title="Dashboards">
    <DbWorkspace :id="id" />
  </NuxtLayout>
</template>
