<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useQuery, useQueryState } from "#imports";
import { z } from "zod";
import { projectName } from "../../inputs";
import { useSeoRun } from "../composables/useSeoRun";

const props = defineProps<{ projectId: string }>();
const scope = { projectId: props.projectId };
const { run, state } = useSeoRun();
const lists = useQuery(
  "seo-research/queries/keyword-lists",
  scope,
  z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      keywordCount: z.number(),
    }),
  ),
  { awaitInitial: false },
);
const selectedList = ref("");
const result = useQueryState(lists);
const items = computed(() => {
  const available = result.value;
  return available.state === "success"
    ? available.data.map(({ id, name, keywordCount }) => ({
        label: `${name} (${keywordCount})`,
        value: id,
      }))
    : [];
});
const selected = computed({
  get: () =>
    items.value.some(({ value }) => value === selectedList.value)
      ? selectedList.value
      : (items.value[0]?.value ?? ""),
  set: (id: string) => {
    selectedList.value = id;
  },
});

const schema = z.object({ name: projectName });
const form = reactive({ name: "" });
async function create({ name }: z.output<typeof schema>) {
  const listId = crypto.randomUUID();
  if (await run("create-list", { ...scope, listId, name }, ["keyword-lists"])) {
    selected.value = listId;
    form.name = "";
  }
}
</script>

<template>
  <div class="space-y-5">
    <GFrame inner-class="p-5">
      <GForm :schema="schema" :state="form" @submit="create">
        <UFormField label="List name" name="name">
          <UInput v-model="form.name" placeholder="Editorial priorities" />
        </UFormField>
        <UButton type="submit" :disabled="state.busy">Create list</UButton>
      </GForm>
    </GFrame>
    <Query :query="lists" loading="spinner">
      <template #default>
        <USelect v-model="selected" :items="items" aria-label="Keyword list" />
        <SeoListDetail
          :key="selected"
          :list-id="selected"
          :project-id="projectId"
        />
      </template>
      <template #empty>
        <GEmptyState
          title="No keyword lists"
          description="Create a list to save keywords and keep their metrics together."
        />
      </template>
    </Query>
  </div>
</template>
