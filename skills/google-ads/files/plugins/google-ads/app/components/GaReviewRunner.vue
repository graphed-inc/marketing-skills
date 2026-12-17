<script setup lang="ts">
import { ref } from "vue";
import { z } from "zod";
withDefaults(defineProps<{ aiAvailable?: boolean; inline?: boolean }>(), {
  aiAvailable: true,
  inline: false,
});
const emit = defineEmits<{ complete: [id: string] }>();
const ai = ref(false);
const open = ref(false);
const cache = useNuxtApp().$graphedQueries;
const summary = ref("");
const { error, busy, run } = useGaRun("review");
const request = ref<{ mode: "review"; ai: boolean }>();
function reset() {
  request.value = undefined;
  error.value = "";
}
function quote() {
  error.value = "";
  request.value = { mode: "review", ai: ai.value };
}
const response = z.object({
  id: z.string(),
  count: z.number().optional(),
  summary: z.string().optional(),
});
async function start() {
  if (!request.value) return;
  const result = await run({ ai: request.value.ai });
  if (!result) return;
  reset();
  const parsed = response.safeParse(result);
  if (!parsed.success) {
    summary.value = "A review already used this attempt.";
    return;
  }
  const { summary: message, count } = parsed.data;
  summary.value =
    message ??
    (count === undefined
      ? "Review completed."
      : `${count} proposals generated`);
  emit("complete", parsed.data.id);
  await Promise.all(
    ["proposals", "reviews", "search-terms", "usage"].map((route) =>
      cache.invalidateQueries([`google-ads/queries/${route}`]),
    ),
  );
}
</script>
<template>
  <div class="space-y-3">
    <UButton v-if="!inline && !open" icon="i-lucide-play" @click="open = true">
      Run review
    </UButton>
    <div v-if="inline || open" class="space-y-3">
      <label class="flex items-center gap-2 text-sm">
        <input
          v-model="ai"
          type="checkbox"
          :disabled="busy || !aiAvailable"
          @change="reset()"
        />
        Use AI for ambiguous terms
      </label>
      <p v-if="!aiAvailable" class="text-sm text-muted">
        Add product context in Settings to enable AI judgment.
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          variant="outline"
          :disabled="busy"
          type="button"
          @click="quote()"
        >
          Estimate review
        </UButton>
        <UButton
          v-if="!inline"
          variant="ghost"
          :disabled="busy"
          @click="
            open = false;
            reset();
          "
        >
          Close
        </UButton>
      </div>
      <GaEstimate v-if="request" :request="request">
        <template #default="{ label }">
          <div class="flex flex-wrap items-center gap-3">
            <p class="text-sm font-medium">{{ label }}</p>
            <UButton type="button" :loading="busy" @click="start()">
              Yes, run
            </UButton>
          </div>
        </template>
      </GaEstimate>
      <p v-if="error" role="alert" class="text-error">{{ error }}</p>
      <p v-if="summary" role="status" class="text-sm text-success">
        {{ summary }}
      </p>
    </div>
  </div>
</template>
