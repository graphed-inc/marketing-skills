<script setup lang="ts">
import { ref } from "vue";
import { useSwQuery } from "../composables/useSwQuery";
import { useSwRun } from "../composables/useSwRun";
import { articleLink } from "../utils/sw-data";

const props = defineProps<{
  projectId: string;
  itemId: string;
  keyword: string;
  /** The link named Search Console dates, so numbers should be saved. */
  expectsEvidence?: boolean;
}>();
const runs = useSwRun();
const confirming = ref(false);
const brief = useSwQuery("brief", () => ({
  projectId: props.projectId,
  itemId: props.itemId,
}));
</script>

<template>
  <Query :query="brief">
    <template #loading>
      <Skeleton class="h-9 w-32" label="Checking for a brief" />
    </template>
    <template #default="{ data }">
      <UButton v-if="data.brief" :to="articleLink('brief', projectId, itemId)">
        Open brief
      </UButton>
      <UButton v-else :disabled="runs.state.busy" @click="confirming = true">
        Generate brief
      </UButton>
      <p
        v-if="expectsEvidence && !data.searchConsole"
        class="text-sm text-muted"
      >
        Search Console numbers couldn’t be confirmed, so the brief won’t use
        them.
      </p>
      <SwConfirm
        v-if="confirming"
        action="brief"
        :project-id="projectId"
        :item-id="itemId"
        :keyword="keyword"
        :ranking-page="data.searchConsole?.page"
        @close="confirming = false"
      />
    </template>
  </Query>
</template>
