<script setup lang="ts">
import { ref } from "vue";
import { hookTypes } from "../../analysis-shared";
import { platform, type Competitor } from "../../inputs";
import type { AsLibraryState } from "../composables/useAsLibrary";
import type { AsResult } from "../composables/useAsQuery";
import { platformNames } from "../utils/as-display";

const props = defineProps<{
  competitors: Competitor[] | undefined;
  state: AsLibraryState;
}>();
const {
  competitor, selectedPlatform, status, hookType, angle, search, offset, limit,
  library, summary, hasFilters, clearFilters,
} = props.state;
const selected = ref<{ id: string; title: string }>();
function angleOptions(data: AsResult<"competitors">) {
  return [
    ...new Set([
      ...data.topAngles.map(({ label }) => label),
      ...data.competitors.flatMap(({ topAngles }) =>
        topAngles.map(({ label }) => label),
      ),
    ]),
  ];
}
const selectClass =
  "w-full rounded-lg border border-ink/15 bg-paper px-3 py-2 text-sm";
</script>

<template>
  <div v-if="props.competitors" class="space-y-4">
    <GFrame inner-class="p-4">
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <label class="col-span-2 grid gap-1 text-sm font-medium sm:col-span-1">
          Search ads
          <UInput
            v-model="search"
            type="search"
            maxlength="300"
            placeholder="Headline or copy"
            class="w-full"
          />
        </label>
        <label class="grid gap-1 text-sm font-medium">
          Competitor
          <select
            v-model="competitor"
            aria-label="Competitor"
            :class="selectClass"
          >
            <option value="">All competitors</option>
            <option
              v-for="item in props.competitors"
              :key="item.domain"
              :value="item.domain"
            >
              {{ item.name }}
            </option>
          </select>
        </label>
        <label class="grid gap-1 text-sm font-medium">
          Platform
          <select
            v-model="selectedPlatform"
            aria-label="Platform"
            :class="selectClass"
          >
            <option value="">All platforms</option>
            <option v-for="item in platform.options" :key="item" :value="item">
              {{ platformNames[item] }}
            </option>
          </select>
        </label>
        <label class="grid gap-1 text-sm font-medium">
          Status
          <select v-model="status" aria-label="Status" :class="selectClass">
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </label>
        <label class="grid gap-1 text-sm font-medium">
          Hook type
          <select
            v-model="hookType"
            aria-label="Hook type"
            :class="selectClass"
          >
            <option value="">All hooks</option>
            <option v-for="item in hookTypes" :key="item" :value="item">
              {{ item }}
            </option>
          </select>
        </label>
        <label class="relative grid gap-1 text-sm font-medium">
          Angle
          <input
            v-model="angle"
            list="as-angle-options"
            maxlength="120"
            placeholder="All angles"
            :class="selectClass"
          />
          <Query :query="summary">
            <template #loading>
              <Skeleton
                label="Loading angle suggestions"
                class="absolute bottom-0 h-0.5 w-full"
              />
            </template>
            <template #error="{ retry }">
              <button
                type="button"
                class="text-left text-xs text-ember-ink underline"
                @click="retry()"
              >
                Retry loading angle suggestions
              </button>
            </template>
            <template #default="{ data }">
              <datalist id="as-angle-options">
                <option
                  v-for="item in angleOptions(data)"
                  :key="item"
                  :value="item"
                />
              </datalist>
            </template>
          </Query>
        </label>
      </div>
    </GFrame>
    <Query :query="library">
      <template #loading><AsLibrarySkeleton :cards="limit" /></template>
      <template #error="{ retry }">
        <AsQueryError title="Couldn’t load the library" @retry="retry()" />
      </template>
      <template #default="{ data }">
        <template v-if="data.ads.length">
          <p role="status" class="text-sm tabular-nums text-muted">
            {{ offset + 1 }}–{{ offset + data.ads.length }} of
            {{ data.total }} ads
          </p>
          <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <AsAdCard
              v-for="ad in data.ads"
              :key="ad.id"
              :ad="ad"
              @select="
                selected = {
                  id: ad.id,
                  title: ad.headline || ad.hook || 'Ad detail',
                }
              "
            />
          </div>
        </template>
        <GEmptyState
          v-else-if="offset"
          title="No ads on this page"
          description="Go back to the previous page to see more ads."
        />
        <GEmptyState
          v-else-if="hasFilters"
          title="No matching ads"
          description="Try clearing the filters to see more of your library."
        >
          <UButton variant="outline" @click="clearFilters">
            Clear filters
          </UButton>
        </GEmptyState>
        <GEmptyState
          v-else
          title="No ads in your library"
          description="Pull ads from Competitors to start building your library."
        >
          <UButton to="/ads/competitors" variant="outline">
            Open Competitors
          </UButton>
        </GEmptyState>
        <div
          v-if="offset || data.nextOffset !== null"
          class="flex justify-end gap-2"
        >
          <UButton
            variant="outline"
            :disabled="offset === 0"
            @click="offset = Math.max(0, offset - limit)"
          >
            Previous
          </UButton>
          <UButton
            variant="outline"
            :disabled="data.nextOffset === null"
            @click="offset = data.nextOffset ?? offset"
          >
            Next
          </UButton>
        </div>
      </template>
    </Query>
    <USlideover
      v-if="selected"
      :open="true"
      :title="selected.title"
      :ui="{ content: 'max-w-xl' }"
      @update:open="
        (open) => {
          if (!open) selected = undefined;
        }
      "
    >
      <template #body>
        <AsAdDetail :id="selected.id" />
      </template>
    </USlideover>
  </div>
</template>
