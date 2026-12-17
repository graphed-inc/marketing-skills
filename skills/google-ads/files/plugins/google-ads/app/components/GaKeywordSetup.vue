<script setup lang="ts">
import { ref } from "vue";
import { z } from "zod";
const keywords = useGaQuery("keywords");
const { error, busy, run } = useGaRun("keywords");
const request = ref<{ mode: "keywords"; target: string }>();
function reset() {
  request.value = undefined;
  error.value = "";
}
function quote() {
  error.value = "";
  request.value = {
    mode: "keywords",
    target: target.value.trim().toLowerCase(),
  };
}
const client = useGraphed();
const target = ref("");
const typed = ref("");
const selected = ref<string[]>([]);
const results = ref<{ term: string; volume: number }[]>([]);
const status = ref("");
const seedError = ref("");
const saving = ref(false);
const keywordsResult = z.array(
  z.object({ term: z.string(), volume: z.number() }),
);
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
async function start() {
  if (!request.value) return;
  const response = await run({ target: request.value.target });
  if (response === undefined) return;
  reset();
  const parsed = keywordsResult.safeParse(response);
  if (!parsed.success) {
    error.value = "Keyword research returned an invalid result.";
    return;
  }
  results.value = parsed.data;
  selected.value = [];
  status.value = results.value.length
    ? ""
    : "No keywords passed the research filters.";
}
async function propose() {
  const terms = [
    ...new Set([
      ...selected.value,
      ...typed.value
        .split("\n")
        .map((term) => term.trim())
        .filter(Boolean),
    ]),
  ];
  if (!terms.length) return;
  saving.value = true;
  seedError.value = "";
  try {
    const attempt = crypto.randomUUID();
    const handle = await client.start(
      "google-ads/actions/propose-keywords",
      { attempt, terms },
      { idempotencyKey: attempt },
    );
    const result = z.object({ count: z.number() }).parse(await handle.result());
    status.value = `${result.count} Testing keyword proposals saved.`;
    typed.value = "";
    selected.value = [];
  } catch (cause) {
    seedError.value =
      cause instanceof Error
        ? cause.message
        : "Couldn’t save keyword proposals.";
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <div class="space-y-5">
    <Query :query="keywords">
      <template #loading>
        <GaListSkeleton label="Loading existing keywords" />
      </template>
      <template #empty>
        <GEmptyState
          title="No active Testing or Winners keywords have synced"
          description="Wait for the warehouse sync, research more keywords, or enter your own below."
        />
      </template>
      <template #default="{ data, refreshing }">
        <div
          :aria-busy="refreshing"
          class="max-h-52 overflow-auto rounded-lg border border-ink/10"
        >
          <ul class="divide-y divide-ink/10">
            <li
              v-for="(row, index) in data"
              :key="index"
              class="flex flex-wrap justify-between gap-2 px-3 py-2.5 text-sm"
            >
              <span class="font-medium">{{ row.term }}</span>
              <span class="text-muted">
                {{ row.campaign }} · {{ row.negative ? "Negative " : ""
                }}{{ row.matchType }}
              </span>
            </li>
          </ul>
        </div>
      </template>
    </Query>
    <section class="space-y-3 rounded-lg border border-ink/10 p-4">
      <h3 class="font-semibold">Research more keywords</h3>
      <p class="text-sm text-muted">
        Find US English keyword ideas from a product domain using DataForSEO.
      </p>
      <div class="flex flex-wrap items-end gap-2">
        <UFormField label="Research domain">
          <UInput
            v-model="target"
            placeholder="example.com"
            maxlength="253"
            :disabled="busy"
            @update:model-value="reset()"
          />
        </UFormField>
        <UButton
          type="button"
          variant="outline"
          :disabled="!domain.test(target.trim()) || busy"
          @click="quote()"
        >
          Estimate research
        </UButton>
      </div>
      <GaEstimate v-if="request" :request="request">
        <template #default="{ label }">
          <div class="flex flex-wrap items-center gap-3">
            <span class="text-sm font-medium">{{ label }}</span>
            <UButton type="button" :loading="busy" @click="start()">
              Yes, run
            </UButton>
          </div>
        </template>
      </GaEstimate>
      <p v-if="error" role="alert" class="text-error">{{ error }}</p>
      <ul
        v-if="results.length"
        class="max-h-52 divide-y divide-ink/10 overflow-auto"
      >
        <li v-for="row in results" :key="row.term">
          <label class="flex flex-wrap items-center gap-2 py-2 text-sm">
            <input v-model="selected" type="checkbox" :value="row.term" />
            {{ row.term }}
            <span class="text-muted">{{ row.volume }} monthly searches</span>
          </label>
        </li>
      </ul>
    </section>
    <div class="space-y-2">
      <UFormField
        label="Add your own keywords"
        description="Enter up to 25 phrases, one per line."
      >
        <UTextarea v-model="typed" :rows="2" class="w-full" />
      </UFormField>
      <UButton
        type="button"
        variant="outline"
        :loading="saving"
        :disabled="!typed.trim() && !selected.length"
        @click="propose()"
      >
        Propose selected keywords
      </UButton>
      <p v-if="status" role="status" class="text-sm text-muted">{{ status }}</p>
      <p v-if="seedError" role="alert" class="text-error">{{ seedError }}</p>
    </div>
  </div>
</template>
