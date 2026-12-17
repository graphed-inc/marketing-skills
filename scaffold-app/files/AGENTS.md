# Cloud App starter

Render query data only in the success state. Match the loading skeleton to
the loaded layout. Use a spinner for small controls or an area whose layout
is unknown.

```vue
<script setup lang="ts">
const metrics = useQuery("queries/metrics", {}, metricsSchema, {
  awaitInitial: false,
});
</script>

<template>
  <Query :query="metrics">
    <template #loading><SkeletonStat /></template>
    <template #default="{ data }"><KpiTile label="Visits" :value="data.visits" /></template>
  </Query>
</template>
```

Render query components on the server too, without a `<ClientOnly>` wrapper.
The bundled ESLint preset enforces query display states in Vue templates.
Keep the page title in `GPageHeader` and use the dashboard layout's
`actions` slot for the project or site selector.

## First-paint data

Declare independent reads with `awaitInitial: false` and render each section
through `<Query>`. Use an input getter returning `undefined` until a parent
read supplies the parameters. All reads on a page share one server time budget.

## Deploy and adapt

Use the [starter README](README.md) to deploy. Keep App metadata in
`graphed.config.ts` and `graphed.yaml` aligned. When a skill adds a plugin,
preserve existing dependencies, plugin registrations, and Nuxt layers.

The starter's dashboard data is illustrative. Use shared schemas to validate
real inputs and results as you replace it. Say the estimated credit cost
before starting a paid workflow or enabling its schedule.
