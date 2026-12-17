<script setup lang="ts">
import { ref, watch } from "vue";
import { z } from "zod";
import { numberCredits } from "../../demo-shared";
import { sheetKind } from "../../model-shared";

const setup = useEnQuery("setup");
const setupState = useQueryState(setup);
const sheets = useEnQuery("sheets");
const usage = useEnQuery("usage");
const rpc = useEnActions();
const { error, busy } = rpc;
const newSheet = ref(false);
const showSettings = ref(false);
const name = ref("");
const kind = ref<z.output<typeof sheetKind>>("people");
const limit = ref<number>();
const threshold = ref<number>();

watch(
  setupState,
  (state) => {
    if (state.state === "success" && state.data.step !== "done")
      void navigateTo("/enrichment/setup");
  },
  { immediate: true },
);

function createSheet() {
  return rpc.perform(async () => {
    const { id } = z.object({ id: z.string() }).parse(
      await rpc.action("create-sheet", {
        name: name.value,
        kind: kind.value,
      }),
    );
    await navigateTo(`/enrichment/${id}`);
  });
}
function openSettings(settings: {
  dailyCreditLimit: number;
  confirmAbove: number;
}) {
  limit.value = settings.dailyCreditLimit;
  threshold.value = settings.confirmAbove;
  showSettings.value = true;
}

function saveSettings() {
  const dailyCreditLimit = limit.value;
  const confirmAbove = threshold.value;
  if (dailyCreditLimit === undefined || confirmAbove === undefined) return;
  return rpc.perform(async () => {
    await rpc.action("save-settings", { dailyCreditLimit, confirmAbove });
    await Promise.all([setup.refetch(), usage.refetch()]);
    showSettings.value = false;
  });
}
</script>

<template>
  <div class="min-w-0 space-y-6">
    <GPageHeader
      title="Enrichment"
      description="Build a list of people or companies, then fill in the details you need."
    >
      <template #actions>
        <Query :query="setup">
          <template #loading>
            <Skeleton class="h-8 w-28" decorative />
            <Skeleton class="h-8 w-24" decorative />
          </template>
          <template #error />
          <template #default="{ data }">
            <template v-if="data.step === 'done'">
              <UButton
                color="neutral"
                variant="outline"
                @click="openSettings(data.settings)"
              >
                Credit settings
              </UButton>
              <UButton @click="newSheet = true">New sheet</UButton>
            </template>
          </template>
        </Query>
      </template>
    </GPageHeader>
    <GFrame inner-class="overflow-hidden">
      <header
        class="flex flex-wrap items-end justify-between gap-3 border-b border-ink/10 px-5 py-4 sm:px-6"
      >
        <h2 class="font-semibold">Sheets</h2>
        <Query :query="setup">
          <template #loading><Skeleton class="h-5 w-48" decorative /></template>
          <template #error />
          <template #default="{ data }">
            <Query v-if="data.step === 'done'" :query="usage">
              <template #loading>
                <Skeleton class="h-5 w-48" label="Loading credit usage" />
              </template>
              <template #error="{ retry }">
                <UButton size="xs" color="error" variant="ghost" @click="retry">
                  Retry credit usage
                </UButton>
              </template>
              <template #default="{ data: credits }">
                <p class="text-sm text-muted">
                  {{ numberCredits(credits.credits) }} /
                  {{ credits.dailyCreditLimit }} credits billed today
                  <span v-if="credits.unpricedCalls">
                    · {{ numberCredits(credits.estimatedCredits) }} estimated
                  </span>
                </p>
              </template>
            </Query>
          </template>
        </Query>
      </header>
      <Query :query="setup">
        <template #loading>
          <EnSheetListSkeleton label="Loading Enrichment" />
        </template>
        <template #default="{ data: saved }">
          <Query v-if="saved.step === 'done'" :query="sheets">
            <template #loading>
              <EnSheetListSkeleton label="Loading sheets" />
            </template>
            <template #empty>
              <div class="p-6">
                <GEmptyState
                  title="No sheets yet"
                  description="Create a sheet to import or type rows."
                >
                  <UButton @click="newSheet = true">New sheet</UButton>
                </GEmptyState>
              </div>
            </template>
            <template #default="{ data, refreshing }">
              <div :aria-busy="refreshing">
                <NuxtLink
                  v-for="sheet in data"
                  :key="sheet.id"
                  :to="`/enrichment/${sheet.id}`"
                  class="flex items-center justify-between gap-4 border-b border-ink/10 px-5 py-4 last:border-b-0 hover:bg-ink/5 sm:px-6"
                >
                  <span class="flex min-w-0 items-center gap-3">
                    <span
                      aria-hidden="true"
                      class="rounded-lg bg-ink/5 px-2.5 py-2 text-ember-ink"
                    >
                      ▦
                    </span>
                    <span class="truncate font-medium">{{ sheet.name }}</span>
                    <GPill>
                      {{ sheet.kind === "people" ? "People" : "Companies" }}
                    </GPill>
                  </span>
                  <span class="shrink-0 text-sm text-muted">
                    {{ sheet.rowCount }}
                    {{ sheet.rowCount === 1 ? "row" : "rows" }}
                  </span>
                </NuxtLink>
              </div>
            </template>
          </Query>
        </template>
      </Query>
    </GFrame>
    <UModal v-model:open="newSheet" title="New sheet">
      <template #body>
        <form class="space-y-4" @submit.prevent="createSheet">
          <label class="block space-y-1">
            <span>Sheet name</span>
            <UInput v-model="name" class="w-full" required maxlength="120" />
          </label>
          <label class="block space-y-1">
            <span>Row type</span>
            <select
              v-model="kind"
              class="block w-full rounded-lg border border-ink/15 bg-paper p-2"
            >
              <option value="people">People</option>
              <option value="companies">Companies</option>
            </select>
          </label>
          <p v-if="error" role="alert" class="text-error">{{ error }}</p>
          <UButton type="submit" :loading="busy">Create sheet</UButton>
        </form>
      </template>
    </UModal>
    <UModal v-model:open="showSettings" title="Credit settings">
      <template #body>
        <form class="space-y-4" @submit.prevent="saveSettings">
          <label class="block space-y-1">
            <span>Daily credit limit</span>
            <UInput
              v-model.number="limit"
              type="number"
              min="0"
              step="any"
              required
              class="w-full"
            />
          </label>
          <label class="block space-y-1">
            <span>Confirm above (credits)</span>
            <UInput
              v-model.number="threshold"
              type="number"
              min="0"
              step="any"
              required
              class="w-full"
            />
          </label>
          <p v-if="error" role="alert" class="text-error">{{ error }}</p>
          <UButton type="submit" :loading="busy">Save settings</UButton>
        </form>
      </template>
    </UModal>
  </div>
</template>
