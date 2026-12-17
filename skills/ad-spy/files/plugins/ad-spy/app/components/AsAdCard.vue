<script setup lang="ts">
import type { AsResult } from "../composables/useAsQuery";
import { platformNames, shortDate } from "../utils/as-display";
defineProps<{ ad: AsResult<"ads">["ads"][number] }>();
defineEmits<{ select: [] }>();
</script>

<template>
  <article
    class="relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-ink/10 bg-paper hover:border-ink/25"
  >
    <AsThumbnail :ad="ad" />
    <div class="flex flex-1 flex-col gap-2.5 break-words p-4">
      <div class="flex flex-wrap gap-1.5">
        <GPill>{{ platformNames[ad.platform] }}</GPill>
        <GPill :tone="ad.active ? 'success' : 'neutral'">
{{
          ad.active ? "Active" : "Inactive"
        }}
</GPill>
      </div>
      <p class="text-sm font-medium text-muted">{{ ad.advertiser }}</p>
      <h2 class="text-base font-semibold leading-snug">
        <button
          type="button"
          class="text-left after:absolute after:inset-0"
          @click="$emit('select')"
        >
          {{ ad.headline || ad.hook || "Untitled ad" }}
        </button>
      </h2>
      <p v-if="ad.copy" class="line-clamp-2 text-sm text-muted">
        {{ ad.copy }}
      </p>
      <p v-if="ad.cta" class="text-sm">
        <span class="font-medium">CTA</span> {{ ad.cta }}
      </p>
      <div class="mt-auto flex flex-wrap gap-1.5">
        <GPill v-if="ad.hookType">{{ ad.hookType }}</GPill>
        <GPill v-if="ad.angle" tone="ember">{{ ad.angle }}</GPill>
      </div>
      <p
        class="flex flex-wrap gap-x-3 gap-y-1 border-t border-ink/10 pt-2 text-xs text-muted"
      >
        <span>First {{ shortDate(ad.firstSeenAt) }}</span>
        <span>Last {{ shortDate(ad.lastSeenAt) }}</span>
      </p>
    </div>
  </article>
</template>
