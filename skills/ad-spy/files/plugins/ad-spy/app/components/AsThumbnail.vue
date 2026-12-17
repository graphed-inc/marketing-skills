<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { AsResult } from "../composables/useAsQuery";
import { safeHttpUrl } from "../utils/as-display";

const props = defineProps<{ ad: AsResult<"ads">["ads"][number] }>();
const sources = computed(() =>
  props.ad.media.flatMap((item) => {
    const url = safeHttpUrl(item.kind === "video" ? item.thumbnail : item.url);
    return url ? [url] : [];
  }),
);
const index = ref(0);
watch(sources, () => {
  index.value = 0;
});
</script>

<template>
  <div
    class="relative grid aspect-[16/9] place-items-center overflow-hidden bg-ink/5"
  >
    <img
      v-if="sources[index]"
      :key="sources[index]"
      :src="sources[index]"
      alt=""
      referrerpolicy="no-referrer"
      class="absolute inset-0 size-full object-cover"
      @error="index++"
    />
    <span v-else class="flex items-center gap-2 text-sm text-muted">
      <UIcon name="i-lucide-image-off" class="size-4" />
      Preview unavailable
    </span>
    <span
      v-if="ad.mediaType.includes('video')"
      class="absolute bottom-2 left-2 rounded-md bg-paper px-2 py-1 text-xs font-medium"
    >
      Video
    </span>
  </div>
</template>
