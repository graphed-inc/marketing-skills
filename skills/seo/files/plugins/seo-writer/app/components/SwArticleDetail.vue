<script setup lang="ts">
import { computed } from "vue";
import { navigateTo, useQueryState, useRoute } from "#imports";
import { useSwQuery, type SwProject } from "../composables/useSwQuery";
import { articleLink } from "../utils/sw-data";

const props = defineProps<{
  project: SwProject;
  section: "brief" | "draft";
  item: string;
}>();
const route = useRoute();
const queue = useSwQuery("queue", () => ({
  projectId: props.project.id,
  offset: 0,
}));
const queueState = useQueryState(queue);
const available = computed(() => {
  const state = queueState.value;
  return state.state === "success"
    ? state.data.items.filter((row) => Boolean(row[props.section]))
    : undefined;
});

const itemId = computed(() => props.item || available.value?.[0]?.id);
const version = computed(() =>
  typeof route.query.version === "string" ? route.query.version : "",
);
const scope = computed(() => ({
  projectId: props.project.id,
  itemId: itemId.value ?? "",
}));
function changeItem(event: Event) {
  if (event.target instanceof HTMLSelectElement)
    void navigateTo(
      articleLink(props.section, props.project.id, event.target.value),
    );
}
</script>

<template>
  <div class="space-y-5">
    <Query :query="queue">
      <template #loading>
        <div class="max-w-lg space-y-1">
          <Skeleton decorative class="h-5 w-24" />
          <Skeleton class="h-10 w-full" label="Loading article choices" />
        </div>
        <SwDocumentSkeleton :section="section" />
      </template>
      <template #default>
        <label
          v-if="available?.length"
          class="grid max-w-lg gap-1 text-sm font-medium"
        >
          Queue item
          <select
            :value="itemId"
            class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2"
            @change="changeItem"
          >
            <option
              v-if="itemId && !available.some(({ id }) => id === itemId)"
              :value="itemId"
            >
              Selected article
            </option>
            <option v-for="row in available" :key="row.id" :value="row.id">
              {{ row.keyword }}
            </option>
          </select>
        </label>
        <template v-if="itemId">
          <SwBrief v-if="section === 'brief'" :key="itemId" :scope="scope" />
          <SwDraft
            v-else
            :key="itemId"
            :scope="scope"
            :project="project"
            :version="version"
          />
        </template>
        <GEmptyState
          v-else
          :title="
            section === 'brief'
              ? 'No briefs on this queue page'
              : 'No drafts on this queue page'
          "
        >
          <UButton :to="articleLink('queue', project.id)">Open queue</UButton>
        </GEmptyState>
      </template>
    </Query>
  </div>
</template>
