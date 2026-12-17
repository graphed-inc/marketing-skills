<script setup lang="ts">
import { useQueryState } from "#imports";
import { useSwQuery } from "../composables/useSwQuery";
import { formatEstimate } from "../utils/sw-data";
import { useSwRun } from "../composables/useSwRun";

const props = defineProps<{
  action: "brief" | "draft" | "push";
  projectId: string;
  itemId: string;
  keyword: string;
  draftId?: string;
}>();
const emit = defineEmits<{ close: [] }>();
const runs = useSwRun();
const estimate = useSwQuery("estimate", () => ({
  projectId: props.projectId,
  itemId: props.itemId,
}));
const estimateState = useQueryState(estimate);
const actions = { brief: "brief", draft: "draft", push: "push-to-cms" };
const titles = {
  brief: "Generate a brief",
  draft: "Generate a draft",
  push: "Push to CMS",
};
const descriptions = {
  brief: "Read the search results and save a new content brief.",
  draft: "Write the article from the latest brief and save a new version.",
  push: "Create an unpublished draft in the configured WordPress site.",
};
function confirm() {
  if (estimateState.value.state !== "success" || runs.state.busy) return;
  const { action, projectId, itemId, draftId } = props;
  emit("close");
  void runs.run(
    actions[action],
    { projectId, itemId, ...(action === "push" && draftId ? { draftId } : {}) },
    ["queue", "brief", "draft", "estimate", "page-inventory"],
  );
}
</script>

<template>
  <UModal
    :open="true"
    :title="titles[action]"
    :description="keyword"
    @update:open="
      (open) => {
        if (!open) $emit('close');
      }
    "
  >
    <template #body>
      <div class="space-y-3">
        <p>{{ descriptions[action] }}</p>
        <Query :query="estimate">
          <template #loading
            >
<Skeleton class="h-6 w-44" label="Loading estimate"
          />
</template>
          <template #default="{ data }">
            <p class="font-semibold">
              Estimated cost {{ formatEstimate(data[action]) }}
            </p>
          </template>
        </Query>
      </div>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="$emit('close')">
        Cancel
      </UButton>
      <UButton
        :disabled="estimateState.state !== 'success' || runs.state.busy"
        @click="confirm"
      >
        Yes, run
      </UButton>
    </template>
  </UModal>
</template>
