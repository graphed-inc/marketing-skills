<script setup lang="ts">
import { computed, ref, useId } from "vue";
import { selectedMetaPageIds, type Competitor } from "../../inputs";
import { matchMetaPages } from "../../meta-matches";
import { parseMetaPageId, type Lookup } from "../utils/as-setup";

const props = defineProps<{
  company: Competitor;
  match?: Lookup["candidates"][number];
}>();
const emit = defineEmits<{ change: [pageIds: string[]] }>();
const selected = computed(() => selectedMetaPageIds(props.company));
const options = computed(() => {
  const named = matchMetaPages(props.company, props.match?.meta ?? []).candidates;
  const advertisers = props.match?.metaAdvertisers ?? [];
  const matched = new Set([...named, ...advertisers].map(({ id }) => id));
  return [
    ...named.map((page) => ({ ...page, advertiser: false })),
    ...advertisers.map((page) => ({ ...page, advertiser: true })),
    ...selected.value.filter((id) => !matched.has(id)).map((id) => ({
      id,
      name: "",
      advertiser: false,
      region: null,
      verified: false,
    })),
  ];
});
const manual = ref("");
const error = ref("");
const errorId = useId();

function toggle(id: string) {
  emit("change", selected.value.includes(id)
    ? selected.value.filter((pageId) => pageId !== id)
    : [...selected.value, id]);
}

function addPage() {
  const id = parseMetaPageId(manual.value);
  if (!id) {
    error.value = "Enter a numeric Meta page ID or an Ad Library link for a page.";
    return;
  }
  if (!selected.value.includes(id)) emit("change", [...selected.value, id]);
  manual.value = "";
  error.value = "";
}
</script>

<template>
  <fieldset class="min-w-0 space-y-2 sm:col-span-2">
    <legend class="text-sm font-medium">Meta pages</legend>
    <label
      v-for="option in options"
      :key="option.id"
      class="flex items-start gap-2 break-words text-sm"
    >
      <input
        type="checkbox"
        class="mt-1"
        :checked="selected.includes(option.id)"
        @change="toggle(option.id)"
      />
      <span class="min-w-0">
        {{ option.name ? `${option.name} · ${option.id}` : `Page ${option.id}` }}
        {{ option.region ? ` · ${option.region}` : "" }}
        {{ option.verified ? " · Verified" : "" }}
        {{ option.advertiser ? " · Parent/advertiser page" : "" }}
      </span>
    </label>
    <label class="block space-y-1 text-sm">
      <span>Meta page ID or Ad Library URL</span>
      <input
        v-model="manual"
        class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2 text-sm"
        maxlength="2048"
        :aria-invalid="Boolean(error)"
        :aria-describedby="error ? errorId : undefined"
        @input="error = ''"
        @keydown.enter.prevent="addPage"
      />
    </label>
    <p v-if="error" :id="errorId" class="text-sm text-error" role="alert">{{ error }}</p>
    <UButton
      type="button"
      variant="outline"
      size="sm"
      :disabled="!manual.trim()"
      @click="addPage"
    >
      Add Meta page
    </UButton>
  </fieldset>
</template>
