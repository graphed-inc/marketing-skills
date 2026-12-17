<script setup lang="ts">
import { useQuery } from "#imports";
import { asRow, savedReport } from "../utils/seo-data";

const props = defineProps<{ projectId: string; runId: string }>();
const detail = useQuery(
  "seo-research/queries/run-status",
  () => ({ projectId: props.projectId, runId: props.runId }),
  savedReport.nullable(),
  { awaitInitial: false, ssr: false },
);
</script>

<template>
  <Query :query="detail">
    <template #empty>
      <GEmptyState title="Run unavailable" description="Select another run." />
    </template>
    <template #default="{ data }">
      <SeoResult :data="asRow(data.result)" />
    </template>
  </Query>
</template>
