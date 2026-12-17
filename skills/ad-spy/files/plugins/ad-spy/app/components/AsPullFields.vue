<script setup lang="ts">
import { computed, useId } from "vue";
import { estimatePull } from "../../budget";
import { listingEnabled, platform, type Settings } from "../../inputs";
import { platformNames } from "../utils/as-display";

const props = defineProps<{
  config: Settings;
}>();
const fieldId = useId();
const emit = defineEmits<{ change: [value: Settings] }>();
const quiet = computed(() => estimatePull(props.config, "quiet"));
function toggle(item: Settings["platforms"][number], enabled: boolean) {
  const selected = new Set(props.config.platforms);
  if (enabled) selected.add(item);
  else selected.delete(item);
  emit("change", {
    ...props.config,
    platforms: platform.options.filter((value) => selected.has(value)),
  });
}
function numberField(
  field: "adsPerPull" | "maxMetaPages" | "dailyCreditLimit",
  value: string | number,
) {
  emit("change", { ...props.config, [field]: Number(value) });
}
</script>

<template>
  <div class="space-y-4">
    <fieldset class="space-y-2">
      <legend class="text-sm font-medium">Platforms</legend>
      <div class="flex flex-wrap gap-x-5 gap-y-2">
        <UCheckbox
          v-for="item in platform.options"
          :id="`${fieldId}-${item}`"
          :key="item"
          :label="platformNames[item]"
          :model-value="config.platforms.includes(item)"
          @update:model-value="toggle(item, $event === true)"
        />
      </div>
      <p
        v-if="
          config.platforms.includes('meta') &&
          config.competitors.some((company) => !listingEnabled('meta', company))
        "
        class="text-sm text-muted"
      >
        Meta pulls cover competitors with a selected page ID.
      </p>
      <p v-if="config.platforms.includes('meta')" class="text-sm text-muted">
        The new-ad and result-page limits apply to each selected Meta account.
      </p>
    </fieldset>
    <div class="grid gap-3 sm:grid-cols-3">
      <UFormField label="New ads per pull" name="adsPerPull">
        <UInput
          type="number"
          min="1"
          max="50"
          :model-value="config.adsPerPull"
          class="w-full"
          @update:model-value="numberField('adsPerPull', $event)"
        />
      </UFormField>
      <UFormField label="Max result pages per Meta account" name="maxMetaPages">
        <UInput
          type="number"
          min="1"
          max="50"
          :model-value="config.maxMetaPages"
          class="w-full"
          @update:model-value="numberField('maxMetaPages', $event)"
        />
      </UFormField>
      <UFormField label="Daily credit limit" name="dailyCreditLimit">
        <UInput
          type="number"
          min="1"
          max="100000"
          :model-value="config.dailyCreditLimit"
          class="w-full"
          @update:model-value="numberField('dailyCreditLimit', $event)"
        />
      </UFormField>
    </div>
    <UCheckbox
      :id="`${fieldId}-transcripts`"
      label="Fetch Meta video transcripts"
      :model-value="config.transcripts"
      @update:model-value="
        emit('change', { ...config, transcripts: $event === true })
      "
    />
    <div class="space-y-2 rounded-lg bg-ink/5 p-3">
      <slot name="estimate">
        <AsQuietEstimate
          :estimate="quiet"
          :daily-credit-limit="config.dailyCreditLimit"
        />
      </slot>
      <UCheckbox
        :id="`${fieldId}-schedule`"
        label="Enable daily pulls at 08:00 UTC"
        :model-value="config.dailyPull"
        @update:model-value="
          emit('change', { ...config, dailyPull: $event === true })
        "
      />
    </div>
  </div>
</template>
