<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { obQuerySchemas } from "../composables/useObQuery";
import { PLAYBOOK_INCOMPLETE_MARKER } from "../../playbook-shared";

const props = defineProps<{ campaignId: string }>();
const client = useGraphed();
const cache = useNuxtApp().$graphedQueries;
const playbook = useObQuery("playbook", obQuerySchemas.playbook, () => ({
  campaignId: props.campaignId,
}));
const state = useQueryState(playbook);
const savedMarkdown = computed(() =>
  state.value.state === "success" ? state.value.data.markdown : undefined,
);
const { busy, error, quote, estimate, reset, run, parseAi, perform } =
  useObRun();
const markdown = ref("");
const sample = ref("");
const answer = ref("");
const notice = ref("");
const dirty = computed(() => markdown.value !== savedMarkdown.value);
watch(
  savedMarkdown,
  (saved) => {
    if (saved !== undefined) markdown.value = saved;
  },
  { immediate: true },
);
watch([markdown, sample], () => {
  reset();
});

async function save() {
  await perform(async () => {
    await client.call("outbound/actions/save-playbook", {
      campaignId: props.campaignId,
      markdown: markdown.value,
    });
    await Promise.all([
      playbook.refetch(),
      cache.invalidateQueries(["outbound/queries/campaigns"]),
    ]);
    notice.value = "Playbook saved.";
  });
}
async function testSample() {
  const reply = await run();
  if (!reply) return;
  await perform(async () => {
    answer.value = parseAi(reply.result, reply.attempt).text;
  });
}
</script>

<template>
  <Query :query="playbook">
    <template #loading><ObPlaybookSkeleton /></template>
    <template #default="{ data, refreshing }">
      <UAlert v-if="error" color="error" :title="error" />
      <div
        :aria-busy="refreshing"
        class="grid min-w-0 gap-4 lg:grid-cols-[1.25fr_1fr]"
      >
        <GFrame inner-class="space-y-4 p-4 sm:p-5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="text-lg font-semibold">Campaign playbook</h2>
            <GPill>
              {{
                dirty
                  ? "Unsaved"
                  : data.version
                    ? "Version " + data.version
                    : "Starter"
              }}
            </GPill>
          </div>
          <p
            v-if="markdown.includes(PLAYBOOK_INCOMPLETE_MARKER)"
            class="text-sm text-ember-ink"
          >
            Fill in the offer, limits, and sender details, then remove the setup
            marker to enable live drafts.
          </p>
          <UFormField label="Playbook markdown">
            <UTextarea
              v-model="markdown"
              :rows="14"
              maxlength="12000"
              class="w-full font-mono"
            />
          </UFormField>
          <div class="flex flex-wrap items-center gap-3">
            <UButton
              :loading="busy"
              :disabled="!dirty || markdown.trim().length < 40"
              @click="save"
            >
              Save playbook
            </UButton>
            <span v-if="notice" role="status" class="text-sm text-success">{{
              notice
            }}</span>
          </div>
        </GFrame>
        <GFrame inner-class="space-y-4 p-4 sm:p-5">
          <header>
            <h2 class="text-lg font-semibold">Playbook tester</h2>
            <p class="mt-1 text-sm text-ink/65">
              Test the current editor contents with a sample email. The result
              stays here.
            </p>
          </header>
          <UFormField label="Sample email">
            <UTextarea
              v-model="sample"
              :rows="6"
              maxlength="12000"
              placeholder="Paste a reply you’d like to test…"
              class="w-full"
            />
          </UFormField>
          <UButton
            variant="outline"
            icon="i-lucide-sparkles"
            :loading="busy"
            :disabled="!sample.trim() || markdown.trim().length < 40"
            @click="
              estimate(
                'test-playbook',
                { kind: 'sample', campaignId, markdown, sample },
                {
                  count: 1,
                  inputChars: markdown.length + sample.length + 1950,
                },
              )
            "
          >
            Estimate AI run
          </UButton>
          <ObAiGate
            :label="quote"
            :busy="busy"
            @run="testSample"
            @cancel="reset"
          />
          <div
            v-if="answer"
            class="rounded-xl border border-ink/10 bg-ink/2 p-3"
          >
            <h3 class="mb-2 text-sm font-semibold">Sample result</h3>
            <p class="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
              {{ answer }}
            </p>
          </div>
        </GFrame>
      </div>
    </template>
  </Query>
</template>
