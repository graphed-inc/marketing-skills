<script setup lang="ts">
import { useAsQuery, type AsResult } from "../composables/useAsQuery";
import { platformNames, safeHttpUrl, shortDate } from "../utils/as-display";

const props = defineProps<{ id: string }>();
const query = useAsQuery("ad", () => ({ id: props.id }), { ssr: false });
function tagGroups(row: NonNullable<AsResult<"ad">>) {
  return [
    { label: "Hook", values: [row.hook] },
    { label: "Hook type", values: [row.hookType] },
    { label: "Angle", values: [row.angle] },
    { label: "Offer", values: [row.offer] },
    { label: "Creative style", values: [row.creativeStyle] },
    { label: "Audience", values: [row.audience] },
    { label: "Emotions", values: row.emotions ?? [] },
    { label: "Pain points", values: row.painPoints ?? [] },
    { label: "Benefits", values: row.benefits ?? [] },
    { label: "Tags", values: row.tags ?? [] },
  ].flatMap(({ label, values }) => {
    const list = values.filter((value): value is string => Boolean(value));
    return list.length ? [{ label, list }] : [];
  });
}
</script>

<template>
  <Query :query="query">
    <template #loading>
      <div
        role="status"
        aria-busy="true"
        aria-label="Loading ad"
        class="space-y-5"
      >
        <Skeleton decorative class="aspect-video w-full" />
        <Skeleton decorative class="h-5 w-44" />
        <Skeleton decorative class="h-5 w-64 max-w-full" />
        <SkeletonText decorative :lines="4" />
        <SkeletonText decorative :lines="2" />
      </div>
    </template>
    <template #error="{ retry }">
      <AsQueryError title="Couldn’t load the ad" @retry="retry()" />
    </template>
    <template #empty>
      <GEmptyState
        title="Ad unavailable"
        description="Close this panel to browse other ads in the library."
      />
    </template>
    <template #default="{ data: ad }">
      <div class="space-y-5 break-words">
        <AsThumbnail :ad="ad" />
        <div class="flex flex-wrap items-center gap-2">
          <GPill>{{ platformNames[ad.platform] }}</GPill>
          <GPill :tone="ad.active ? 'success' : 'neutral'">
            {{ ad.active ? "Active" : "Inactive" }}
          </GPill>
          <span class="text-sm font-medium">{{ ad.advertiser }}</span>
        </div>
        <p class="text-sm text-muted">
          First seen {{ shortDate(ad.firstSeenAt) }} · Last seen
          {{ shortDate(ad.lastSeenAt) }}
        </p>
        <div class="space-y-2">
          <h3 class="font-semibold">Ad copy</h3>
          <p class="whitespace-pre-wrap">
            {{ ad.copy || "No copy available." }}
          </p>
          <p v-if="ad.cta" class="text-sm">
            <span class="font-medium">CTA</span> {{ ad.cta }}
          </p>
        </div>
        <div v-if="ad.transcript" class="space-y-2">
          <h3 class="font-semibold">Transcript</h3>
          <p class="whitespace-pre-wrap">{{ ad.transcript }}</p>
        </div>
        <div class="flex flex-wrap gap-4">
          <a
            v-if="safeHttpUrl(ad.landingUrl)"
            :href="safeHttpUrl(ad.landingUrl)"
            target="_blank"
            rel="noopener noreferrer"
            class="text-ember-ink underline"
            >Landing page</a
          >
          <a
            v-if="safeHttpUrl(ad.libraryUrl)"
            :href="safeHttpUrl(ad.libraryUrl)"
            target="_blank"
            rel="noopener noreferrer"
            class="text-ember-ink underline"
            >Platform library</a
          >
        </div>
        <dl
          v-if="tagGroups(ad).length"
          class="grid gap-3 border-t border-ink/10 pt-4 sm:grid-cols-2"
        >
          <div
            v-for="{ label, list } in tagGroups(ad)"
            :key="label"
            class="space-y-1"
          >
            <dt class="text-sm font-medium text-muted">{{ label }}</dt>
            <dd class="flex flex-wrap gap-1">
              <GPill v-for="(item, index) in list" :key="index">
{{
                item
              }}
</GPill>
            </dd>
          </div>
        </dl>
        <details class="rounded-lg border border-ink/10 p-3">
          <summary class="cursor-pointer font-medium">Raw JSON</summary>
          <pre
            class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs"
            >{{ JSON.stringify(ad.raw, null, 2) }}</pre
          >
        </details>
      </div>
    </template>
  </Query>
</template>
