<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { z } from "zod";
import { externalServiceName, savedSetup } from "../../settings-shared";
import { obQuerySchemas } from "../composables/useObQuery";

const client = useGraphed();
const cache = useNuxtApp().$graphedQueries;
const setup = useObQuery("setup", savedSetup);
const setupState = useQueryState(setup);
const campaigns = useObQuery("campaigns", obQuerySchemas.campaigns);
const campaignState = useQueryState(campaigns);
const { busy, error, quote, estimate, parseAi, perform, reset, run } =
  useObRun();
const service = ref("instantly");
const checkedService = ref("");
const connectionTruncated = ref(false);
const selected = ref<string[]>([]);
const campaignCopy = ref("");
const markdown = ref("");
const sample = ref("");
const answer = ref("");
const starterAttempt = ref("");
const sampleAttempt = ref("");
const primary = computed(() => selected.value[0] ?? "");
const primaryName = computed(() => {
  const result = campaignState.value;
  return result.state === "success"
    ? result.data.find(({ id }) => id === primary.value)?.name
    : undefined;
});
const result = z.object({
  campaigns: z.array(z.object({ id: z.string() })),
  truncated: z.boolean().optional(),
});

function wizardState(saved: z.output<typeof savedSetup>) {
  service.value = saved.config.externalService;
  selected.value = saved.config.campaignIds;
  return { step: saved.step === "done" ? null : saved.step, values: {} };
}

const wizard = useSetupWizard({
  steps: [
    {
      id: "connect",
      title: "Connect Instantly",
      description:
        "Use the name of the Instantly external service configured in Graphed.",
    },
    {
      id: "campaigns",
      title: "Choose campaigns",
      description: "Select the campaigns you want to manage in Outbound.",
    },
    {
      id: "playbook",
      title: "Draft a playbook",
      description:
        "Use your original campaign copy to create a starter playbook for the first selected campaign.",
    },
    {
      id: "test",
      title: "Test a sample",
      description:
        "See how the playbook handles a sample email before opening Outbound.",
    },
  ],
  async load() {
    const result = setupState.value;
    if (result.state !== "success")
      throw new Error("Setup could not be loaded.");
    const saved = result.data;
    if (saved.step === "test" && saved.config.campaignIds[0]) {
      markdown.value = obQuerySchemas.playbook.parse(
        await client.call("outbound/queries/playbook", {
          campaignId: saved.config.campaignIds[0],
        }),
      ).markdown;
    }
    return wizardState(saved);
  },
  async save() {
    const current = wizard.step.value?.id;
    if (current === "connect" && checkedService.value !== service.value.trim())
      throw new Error("Test the connection before continuing.");
    if (current === "campaigns") {
      const result = campaignState.value;
      if (result.state !== "success")
        throw new Error("Load available campaigns before continuing.");
      if (
        !selected.value.length ||
        selected.value.some(
          (id) => !result.data.some((campaign) => campaign.id === id),
        )
      )
        throw new Error("Choose at least one available campaign.");
    }
    if (current === "playbook" && !starterAttempt.value)
      throw new Error("Generate a starter playbook before continuing.");
    if (current === "test" && !sampleAttempt.value)
      throw new Error("Run the sample test before finishing setup.");
    const input: z.output<ReturnType<typeof z.json>> =
      current === "connect"
        ? { step: current, externalService: service.value }
        : current === "campaigns"
          ? { step: current, campaignIds: selected.value }
          : current === "playbook"
            ? {
                step: current,
                campaignId: primary.value,
                markdown: markdown.value,
                attempt: starterAttempt.value,
              }
            : { step: "test", attempt: sampleAttempt.value };
    const saved = savedSetup.parse(
      await client.call("outbound/actions/save-setup", input),
    );
    if (current === "connect" || current === "campaigns")
      await campaigns.refetch().catch(() => undefined);
    if (saved.step === "done") {
      await setup.refetch().catch(() => undefined);
      cache.removeQueries(["outbound/queries/campaigns"]);
    }
    reset();
    return wizardState(saved);
  },
});

watch([campaignCopy, sample], () => {
  reset();
});

function testConnection() {
  return perform(async () => {
    const name = externalServiceName.parse(service.value);
    const connected = result.parse(
      await client.call("outbound/queries/connection-test", {
        externalService: name,
      }),
    );
    checkedService.value = name;
    connectionTruncated.value = Boolean(connected.truncated);
  });
}

function quoteAi(kind: "starter" | "sample") {
  const input: Record<string, z.output<ReturnType<typeof z.json>>> = kind ===
  "starter"
    ? { kind, campaignId: primary.value, copy: campaignCopy.value }
    : {
        kind,
        campaignId: primary.value,
        markdown: markdown.value,
        sample: sample.value,
      };
  return estimate("test-playbook", input, {
    count: 1,
    structured: kind === "sample",
    inputChars:
      kind === "starter"
        ? campaignCopy.value.length + 350
        : markdown.value.length + sample.value.length + 1950,
  });
}

async function runAi(kind: "starter" | "sample") {
  const reply = await run();
  if (!reply) return;
  await perform(async () => {
    const result = parseAi(reply.result, reply.attempt);
    if (kind === "starter") {
      markdown.value = result.text;
      starterAttempt.value = result.attempt;
    } else {
      answer.value = result.text;
      sampleAttempt.value = result.attempt;
    }
  });
}
</script>

<template>
  <div class="mx-auto max-w-3xl space-y-5">
    <GPageHeader
      title="Set up Outbound"
      description="Connect Instantly and try your first playbook. Selected campaigns start in Draft replies mode."
    />
    <Query :query="setup">
      <template #loading>
        <GFrame inner-class="space-y-6 p-4 sm:p-7">
          <SkeletonText :lines="4" label="Loading setup" />
        </GFrame>
      </template>
      <template #default>
        <SetupWizard :wizard="wizard">
          <template #default="{ step }">
            <UAlert v-if="error" color="error" :title="error" />
            <div v-if="step.id === 'connect'" class="space-y-3">
              <UFormField label="External service name">
                <UInput
                  v-model="service"
                  class="w-full sm:max-w-80"
                  autocomplete="off"
                />
              </UFormField>
              <div class="flex flex-wrap items-center gap-3">
                <UButton
                  variant="outline"
                  icon="i-lucide-plug"
                  :loading="busy"
                  @click="testConnection"
                >
                  Test connection
                </UButton>
                <span
                  v-if="checkedService && checkedService === service.trim()"
                  role="status"
                  class="text-sm text-success"
                  >Instantly connected</span
                >
              </div>
              <p class="text-sm text-ink/65">
                The connection test is a free read from Instantly.
              </p>
              <p
                v-if="checkedService === service.trim() && connectionTruncated"
                class="text-sm text-ember-ink"
              >
                Only the first 25 Instantly campaigns can be listed through this
                connection.
              </p>
            </div>
            <Query v-else-if="step.id === 'campaigns'" :query="campaigns">
              <template #loading>
                <div
                  class="space-y-2"
                  role="status"
                  aria-label="Loading available campaigns"
                  aria-busy="true"
                >
                  <Skeleton
                    v-for="row in 3"
                    :key="row"
                    decorative
                    class="h-[2.875rem] w-full rounded-xl"
                  />
                </div>
              </template>
              <template #empty>
                <GEmptyState
                  title="No campaigns available"
                  description="Add a campaign in the connected Instantly workspace, then reload the list."
                >
                  <UButton
                    variant="outline"
                    @click="campaigns.refetch().catch(() => undefined)"
                    >
Reload campaigns
</UButton
                  >
                </GEmptyState>
              </template>
              <template #default="{ data: rows, refreshing }">
                <fieldset :aria-busy="refreshing" class="space-y-2">
                  <legend class="sr-only">Available campaigns</legend>
                  <label
                    v-for="campaign in rows"
                    :key="campaign.id"
                    class="flex items-center gap-3 rounded-xl border border-ink/10 p-3 text-sm"
                  >
                    <input
                      v-model="selected"
                      type="checkbox"
                      :value="campaign.id"
                      class="size-4 accent-ember"
                    />
                    {{ campaign.name }}
                  </label>
                </fieldset>
              </template>
            </Query>
            <div v-else-if="step.id === 'playbook'" class="space-y-3">
              <Query :query="campaigns">
                <template #loading
                  >
<Skeleton label="Loading campaign" class="h-16 w-full"
                />
</template>
                <template #default>
                  <ObModeBanner
                    v-if="primaryName"
                    :name="primaryName"
                    mode="draft"
                  />
                </template>
                <template #empty />
              </Query>
              <UFormField label="Campaign copy">
                <UTextarea
                  v-model="campaignCopy"
                  :rows="5"
                  maxlength="12000"
                  class="w-full"
                />
              </UFormField>
              <UButton
                variant="outline"
                icon="i-lucide-sparkles"
                :disabled="busy || campaignCopy.trim().length < 10"
                @click="quoteAi('starter')"
              >
                Estimate AI run
              </UButton>
              <ObAiGate
                :label="quote"
                :busy="busy"
                @run="runAi('starter')"
                @cancel="reset"
              />
              <UFormField v-if="starterAttempt" label="Starter playbook">
                <UTextarea
                  v-model="markdown"
                  :rows="7"
                  maxlength="12000"
                  class="w-full"
                />
              </UFormField>
            </div>
            <div v-else class="space-y-3">
              <UFormField label="Sample email">
                <UTextarea
                  v-model="sample"
                  :rows="5"
                  maxlength="12000"
                  class="w-full"
                />
              </UFormField>
              <UButton
                variant="outline"
                icon="i-lucide-sparkles"
                :disabled="busy || !sample.trim()"
                @click="quoteAi('sample')"
              >
                Estimate AI run
              </UButton>
              <ObAiGate
                :label="quote"
                :busy="busy"
                @run="runAi('sample')"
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
            </div>
          </template>
          <template #complete>
            <div class="space-y-3">
              <h2 class="text-xl font-semibold">Setup complete</h2>
              <p class="text-sm text-ink/65">
                Open Outbound to review your campaigns, reply modes, and
                schedule.
              </p>
              <UButton to="/outbound" rel="noopener noreferrer">
                Open Outbound
              </UButton>
            </div>
          </template>
        </SetupWizard>
      </template>
    </Query>
  </div>
</template>
