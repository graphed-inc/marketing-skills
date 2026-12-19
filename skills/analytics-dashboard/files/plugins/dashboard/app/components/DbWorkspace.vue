<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { isDay, readWindow } from "../../series";
import type { DbResult } from "../composables/useDbQuery";

const props = defineProps<{ id?: string }>();
const route = useRoute();
const router = useRouter();
const boards = useDbQuery("boards");
const boardList = useQueryState(boards, { isEmpty: () => false });
const setup = useDbQuery("setup");
const setupStatus = useQueryState(setup);
const actions = useDbBoards();
const editing = ref<"new" | "edit">();
const busy = ref(false);
const message = ref("");
// Each App has its own origin and localStorage.
const defaultBoardKey = "dashboard:default-board-id";
const rememberedId = ref<string>();
const mounted = ref(false);
onMounted(() => {
  if (!props.id && boardList.value.state === "loading") {
    try {
      rememberedId.value = localStorage.getItem(defaultBoardKey) || undefined;
    } catch {
      // The boards list supplies the default when storage is unavailable.
    }
  }
  mounted.value = true;
});
const selected = computed(() => {
  const result = boardList.value;
  if (result.state !== "success") return;
  return props.id
    ? result.data.find(({ id }) => id === props.id)
    : result.data[0];
});
// Explicit links can fetch immediately. The index waits for the saved order,
// with a remembered ID as a browser-only hint when server data is unavailable.
const viewId = computed(() =>
  boardList.value.state === "loading"
    ? (props.id ?? rememberedId.value)
    : selected.value?.id,
);
const range = computed(() => {
  const { start, end } = route.query;
  return typeof start === "string" &&
    typeof end === "string" &&
    isDay(start) &&
    isDay(end) &&
    start <= end
    ? readWindow(90, start, end)
    : undefined;
});
const selection = () => {
  const id = viewId.value;
  if (id && !editing.value) return { id, ...range.value };
};
const board = useDbQuery("board", selection);

watch(
  [boardList, () => props.id, editing, mounted],
  ([list, id, mode, ready]) => {
    if (!ready || list.state !== "success" || id || mode) return;
    const firstId = list.data[0]?.id;
    rememberedId.value = firstId;
    try {
      if (firstId) localStorage.setItem(defaultBoardKey, firstId);
      else localStorage.removeItem(defaultBoardKey);
    } catch {
      // The current selection works without storage.
    }
  },
  { immediate: true },
);
watch(
  () => props.id,
  () => {
    editing.value = undefined;
  },
);
watch(
  [boardList, setupStatus, editing, () => props.id, mounted],
  ([list, state, mode, id, ready]) => {
    if (
      ready &&
      list.state === "success" &&
      list.data.length === 0 &&
      state.state === "success" &&
      state.data.step !== null &&
      !mode &&
      !id
    )
      void router.replace("/dashboards/setup");
  },
  { immediate: true },
);
async function saved(id: string) {
  // The board's own page replaces this one, so show the board only once there.
  await router.push({ path: `/dashboards/${id}`, query: route.query });
  editing.value = undefined;
}

async function move(list: DbResult<"boards">, id: string, offset: number) {
  const from = list.findIndex((board) => board.id === id);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= list.length || busy.value) return;
  const ids = list.map(({ id }) => id);
  ids.splice(from, 1);
  ids.splice(to, 0, id);
  busy.value = true;
  message.value = "";
  try {
    await actions.reorder(ids);
    message.value = "Board order saved.";
  } catch {
    message.value = "The board order could not be saved.";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="min-w-0 space-y-5">
    <GPageHeader
      title="Dashboards"
      description="Track the metrics that matter across your warehouse sources."
    >
      <template #actions>
        <UButton v-if="editing !== 'new'" @click="editing = 'new'">
          New board
        </UButton>
        <UButton
          v-else-if="setupStatus.state !== 'success'"
          color="neutral"
          variant="ghost"
          @click="editing = undefined"
        >
          Cancel
        </UButton>
      </template>
    </GPageHeader>
    <p v-if="message" role="status" class="text-sm text-ink/65">
      {{ message }}
    </p>
    <Query :query="boards" :is-empty="() => false">
      <template #loading>
        <div v-if="editing !== 'new'" class="space-y-5">
          <div class="flex gap-1.5 border-b border-ink/10 pb-3">
            <Skeleton
              class="h-[38px] w-28 rounded-[9px]"
              label="Loading saved boards"
            />
          </div>
          <div class="space-y-4">
            <SkeletonText
              :lines="2"
              class="max-w-xs"
              label="Loading board details"
            />
            <Skeleton class="h-12 w-full" decorative />
            <DbBoardSkeleton />
          </div>
        </div>
      </template>
      <template #default="{ data }">
        <div
          v-if="data.length"
          class="flex flex-wrap items-center justify-between gap-2 border-b border-ink/10 pb-3"
        >
          <nav aria-label="Saved boards" class="flex min-w-0 flex-wrap gap-1.5">
            <NuxtLink
              v-for="item in data"
              :key="item.id"
              :to="{ path: `/dashboards/${item.id}`, query: route.query }"
              :aria-current="selected?.id === item.id ? 'page' : undefined"
              class="max-w-64 truncate rounded-[9px] border border-ink/10 px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ember"
              :class="
                selected?.id === item.id
                  ? 'bg-ink text-paper'
                  : 'bg-paper text-ink/65 hover:bg-ink/5'
              "
            >
              {{ item.config.title }}
            </NuxtLink>
          </nav>
          <div
            v-if="editing === 'edit' && selected && data.length > 1"
            class="flex gap-1"
          >
            <UButton
              color="neutral"
              variant="ghost"
              :disabled="busy || data[0]?.id === selected.id"
              @click="move(data, selected.id, -1)"
            >
              Move earlier
            </UButton>
            <UButton
              color="neutral"
              variant="ghost"
              :disabled="busy || data.at(-1)?.id === selected.id"
              @click="move(data, selected.id, 1)"
            >
              Move later
            </UButton>
          </div>
        </div>
        <template v-if="editing !== 'new'">
          <DbEditor
            v-if="editing === 'edit' && selected"
            :id="selected.id"
            :key="selected.id"
            :initial="selected.config"
            :default-range="selected.config.defaultRange"
            :start="range?.start"
            :end="range?.end"
            @close="editing = undefined"
            @saved="saved"
            @deleted="
              editing = undefined;
              router.replace({ path: '/dashboards', query: route.query });
            "
          />
          <GEmptyState
            v-else-if="!selected && id"
            title="Board not found"
            description="This board may have been deleted."
          >
            <UButton to="/dashboards" variant="outline">All dashboards</UButton>
          </GEmptyState>
          <Query v-else-if="!selected" :query="setup" loading="spinner">
            <template #default="{ data: settings }">
              <GEmptyState
                v-if="settings.step === null"
                title="No saved boards"
                description="Create a board from a table in your warehouse."
              />
            </template>
          </Query>
        </template>
      </template>
    </Query>
    <DbBoardView
      v-if="selected && !editing"
      :key="selected.id"
      :config="selected.config"
      :board="board"
      :selection="selection"
      :route-dates="range"
      @edit="editing = 'edit'"
    />
    <Query v-if="editing === 'new'" :query="setup">
      <template #loading>
        <GFrame inner-class="space-y-5 p-4 sm:p-6">
          <div
            role="status"
            aria-label="Loading board settings"
            aria-busy="true"
          >
            <SkeletonText :lines="2" class="max-w-xs" decorative />
            <Skeleton class="mt-4 h-10 w-1/2" decorative />
          </div>
        </GFrame>
      </template>
      <template #default="{ data: settings }">
        <DbEditor
          :default-range="settings.values.defaultRange ?? 90"
          @close="editing = undefined"
          @saved="saved"
        />
      </template>
    </Query>
  </div>
</template>
