<script setup lang="ts">
import { ref } from "vue";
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
  /** The site's page that already ranks, so a brief can refresh it. */
  rankingPage?: string | null;
}>();
const emit = defineEmits<{ close: [] }>();
const runs = useSwRun();
const refresh = ref(false);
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
    {
      projectId,
      itemId,
      ...(action === "push" && draftId ? { draftId } : {}),
      ...(action === "brief" && refresh.value ? { refresh: true } : {}),
    },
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
        <fieldset
          v-if="action === 'brief' && rankingPage"
          class="space-y-2 text-sm"
        >
          <legend class="mb-2 wrap-anywhere">
            {{ rankingPage }} already ranks for this keyword.
          </legend>
          <label class="flex items-center gap-2">
            <input v-model="refresh" type="radio" :value="false" />
            Write a new article
          </label>
          <label class="flex items-center gap-2">
            <input v-model="refresh" type="radio" :value="true" />
            Refresh this page
          </label>
          <p v-if="refresh" class="text-muted">
            The brief plans an update to this page. Your live page doesn’t
            change. Pushing the draft creates a separate one in your CMS.
          </p>
        </fieldset>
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
