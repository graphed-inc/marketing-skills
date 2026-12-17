<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { models, type Settings } from "../../settings-shared";
import { obQuerySchemas, type ObCampaign } from "../composables/useObQuery";
import { keepObEdits } from "../utils/ob-edits";
const props = defineProps<{
  campaigns: ObCampaign[];
  config: Settings;
}>();
const emit = defineEmits<{ saved: []; modeChanged: [] }>();
const client = useGraphed();
const route = useRoute();
const toFields = ({ model, dailyCreditLimit, sync }: Settings) => ({
  model,
  budget: dailyCreditLimit,
  sync,
});
let last = toFields(props.config);
const model = ref(last.model);
const budget = ref(last.budget);
const sync = ref(last.sync);
const fields = reactive({ model, budget, sync });
const notice = ref("");
const ask = ref(false);
const { perform, busy, error } = useObRun();
const estimate = useObQuery(
  "sync-estimate",
  obQuerySchemas["sync-estimate"],
  () => ({ model: model.value }),
);
const estimateState = useQueryState(estimate);
const estimateReady = computed(() => estimateState.value.state === "success");
watch([model, sync], () => {
  ask.value = false;
});
const managed = computed(() => {
  const rows = props.campaigns.filter(({ managed }) => managed);
  const focused = route.query.campaign;
  return typeof focused === "string"
    ? rows.filter(({ id }) => id === focused)
    : rows;
});
watch(
  () => props.config,
  (value) => {
    const next = toFields(value);
    Object.assign(fields, keepObEdits(fields, last, next));
    last = next;
  },
);

async function save(confirmed = false) {
  if (sync.value && !estimateReady.value) return;
  if (
    sync.value &&
    (!props.config.sync || model.value !== props.config.model) &&
    !confirmed
  ) {
    ask.value = true;
    return;
  }
  const submitted = { ...fields };
  await perform(async () => {
    await client.call("outbound/actions/save-settings", {
      sync: sync.value,
      dailyCreditLimit: budget.value,
      model: model.value,
      ...(confirmed ? { confirmed: true } : {}),
    });
    last = submitted;
    notice.value = "Settings saved.";
    ask.value = false;
    emit("saved");
  });
}
</script>

<template>
  <div class="grid min-w-0 items-start gap-5 xl:grid-cols-[1fr_1.3fr]">
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <h2 class="text-lg font-semibold">Connection and schedule</h2>
      <div class="rounded-xl border border-ink/10 bg-ink/2 p-3 text-sm">
        <p class="font-semibold">Instantly connection</p>
        <p class="break-all text-ink/65">{{ config.externalService }}</p>
        <p class="mt-1 text-ink/65">
          Instantly calls are not billed by Graphed.
        </p>
      </div>
      <label class="flex flex-col gap-1 text-sm font-medium">
        AI model
        <select
          v-model="model"
          class="h-9 w-full rounded-lg border border-ink/15 bg-paper px-3 text-sm focus-visible:outline-2 focus-visible:outline-ember"
        >
          <option v-for="item in models" :key="item" :value="item">
            {{ item }}
          </option>
        </select>
      </label>
      <UFormField label="Daily AI credit limit">
        <UInput
          v-model.number="budget"
          type="number"
          :min="0"
          :max="1000"
          step="0.01"
          class="w-full"
        />
      </UFormField>
      <USwitch
        v-model="sync"
        label="Schedule daily sync and drafting"
        description="At 08:00 UTC, sync and consider up to 20 new replies."
      />
      <Query :query="estimate">
        <template #loading>
          <div
            class="space-y-2 rounded-xl border border-ink/10 bg-ink/2 p-3 text-sm"
          >
            <SkeletonText :lines="4" label="Loading scheduled AI costs" />
          </div>
        </template>
        <template #default="{ data, refreshing }">
          <dl
            :aria-busy="refreshing"
            class="space-y-2 rounded-xl border border-ink/10 bg-ink/2 p-3 text-sm"
          >
            <div>
              <dt class="font-semibold">Per day</dt>
              <dd class="text-ink/65">{{ data.day.label }}</dd>
            </div>
            <div>
              <dt class="font-semibold">Per month (30 days)</dt>
              <dd class="text-ink/65">{{ data.month.label }}</dd>
            </div>
          </dl>
        </template>
      </Query>
      <UAlert v-if="error" color="error" :title="error" />
      <div class="flex flex-wrap items-center gap-3">
        <UButton
          :loading="busy"
          :disabled="sync && !estimateReady"
          @click="save()"
        >
          Save settings
        </UButton>
        <p v-if="notice" role="status" class="text-sm text-success">
          {{ notice }}
        </p>
      </div>
      <UModal
        v-model:open="ask"
        title="Confirm scheduled AI costs"
        description="Graphed bills for each model call. The daily credit limit applies across Outbound."
      >
        <template #body>
          <Query :query="estimate" loading="spinner">
            <template #default="{ data }">
              <p class="text-sm">
                {{ data.day.label }} per day<br />{{ data.month.label }} per
                month (30 days)
              </p>
            </template>
          </Query>
          <UAlert v-if="error" color="error" :title="error" />
        </template>
        <template #footer>
          <UButton
            variant="outline"
            color="neutral"
            :disabled="busy"
            @click="ask = false"
          >
            Cancel
          </UButton>
          <UButton
            :disabled="!estimateReady"
            :loading="busy"
            @click="save(true)"
          >
            Confirm schedule
          </UButton>
        </template>
      </UModal>
    </GFrame>
    <section aria-label="Campaign reply modes" class="min-w-0 space-y-3">
      <h2 class="text-lg font-semibold">Campaign reply modes</h2>
      <ObCampaignMode
        v-for="campaign in managed"
        :key="campaign.id"
        :campaign="campaign"
        @changed="emit('modeChanged')"
      />
      <GEmptyState
        v-if="!managed.length"
        title="No managed campaigns in this view"
        description="Open Campaigns to see which synced campaigns are managed by Outbound."
      >
        <UButton variant="outline" to="/outbound">Open Campaigns</UButton>
      </GEmptyState>
    </section>
  </div>
</template>
