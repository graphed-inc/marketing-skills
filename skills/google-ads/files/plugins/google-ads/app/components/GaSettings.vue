<script setup lang="ts">
import { reactive, ref, watch } from "vue";
import {
  platformExplanation,
  settings,
  type Settings,
} from "../../settings-shared";
import { keepGaEdits } from "../utils/ga-edits";
const props = defineProps<{ config: Settings }>();
const emit = defineEmits<{ saved: [] }>();
const client = useGraphed();
const cache = useNuxtApp().$graphedQueries;
function toFields(value: Settings) {
  const config = settings.parse(value);
  return {
    customerId: config.customerId,
    loginCustomerId: config.loginCustomerId,
    ...config.campaigns,
    warehouseSchema: config.warehouseSchema,
    dailyReview: config.dailyReview,
    dailyCreditLimit: config.dailyCreditLimit,
    productContext: config.productContext,
    brandTerms: config.brandTerms.join("\n"),
    competitorNames: config.competitorNames.join("\n"),
    blockedTerms: config.blockedTerms.join("\n"),
    negatives: config.caps.negatives,
    budgets: config.caps.budgets,
    maxDailyShiftPct: config.caps.maxDailyShift * 100,
    maxTotalBudget: config.caps.maxTotalBudget,
    targetCpa: config.thresholds.targetCpa,
    wasteMinSpend: config.thresholds.wasteMinSpend,
  };
}
let last = toFields(props.config);
const fields = reactive({ ...last });
watch(
  () => props.config,
  (value) => {
    const next = toFields(value);
    Object.assign(fields, keepGaEdits(fields, last, next));
    last = next;
  },
);
const busy = ref(false);
const error = ref("");
const saved = ref(false);
const names = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
async function save() {
  busy.value = true;
  error.value = "";
  saved.value = false;
  const submitted = { ...fields };
  try {
    const input = settings.parse({
      ...props.config,
      customerId: fields.customerId,
      loginCustomerId: fields.loginCustomerId,
      campaigns: {
        testing: fields.testing,
        winners: fields.winners,
        brand: fields.brand,
      },
      warehouseSchema: fields.warehouseSchema,
      dailyReview: fields.dailyReview,
      dailyCreditLimit: fields.dailyCreditLimit,
      productContext: fields.productContext,
      brandTerms: names(fields.brandTerms),
      competitorNames: names(fields.competitorNames),
      blockedTerms: names(fields.blockedTerms),
      caps: {
        ...props.config.caps,
        negatives: fields.negatives,
        budgets: fields.budgets,
        maxDailyShift: fields.maxDailyShiftPct / 100,
        maxTotalBudget: fields.maxTotalBudget,
      },
      thresholds: {
        ...props.config.thresholds,
        targetCpa: fields.targetCpa,
        wasteMinSpend: fields.wasteMinSpend,
      },
    });
    await client.call("google-ads/actions/save-settings", {
      ...input,
      writes: { enabled: false },
    });
    last = submitted;
    for (const route of [
      "overview",
      "search-terms",
      "proposals",
      "reviews",
      "mutations",
      "keywords",
    ]) {
      cache.removeQueries([`google-ads/queries/${route}`]);
    }
    saved.value = true;
    emit("saved");
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : "Settings could not be saved.";
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <form class="space-y-5" @submit.prevent="save()">
    <GFrame inner-class="space-y-3 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Google Ads writes</h2>
      <USwitch
        :model-value="false"
        label="Apply changes to Google Ads"
        aria-describedby="ga-writes-explanation"
        disabled
      />
      <p id="ga-writes-explanation" class="text-sm text-muted">
        {{ platformExplanation }}
      </p>
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Account and campaign mapping</h2>
      <div class="grid gap-4 sm:grid-cols-2">
        <UFormField label="Customer ID">
          <UInput
            v-model="fields.customerId"
            inputmode="numeric"
            class="w-full"
          />
        </UFormField>
        <UFormField label="Manager account ID">
          <UInput
            v-model="fields.loginCustomerId"
            inputmode="numeric"
            class="w-full"
          />
        </UFormField>
        <UFormField label="Testing campaign ID">
          <UInput v-model="fields.testing" inputmode="numeric" class="w-full" />
        </UFormField>
        <UFormField label="Winners campaign ID">
          <UInput v-model="fields.winners" inputmode="numeric" class="w-full" />
        </UFormField>
        <UFormField label="Brand campaign ID">
          <UInput v-model="fields.brand" inputmode="numeric" class="w-full" />
        </UFormField>
        <GaWarehouseSource
          v-model="fields.warehouseSchema"
          label="Warehouse source"
          keep-selection
        />
      </div>
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Review schedule and limits</h2>
      <label class="flex items-center gap-2 text-sm">
        <input v-model="fields.dailyReview" type="checkbox" />
        Run a free daily review at 8 a.m. Eastern
      </label>
      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <UFormField label="Daily credit limit">
          <UInput
            v-model.number="fields.dailyCreditLimit"
            type="number"
            min="0"
            step="0.01"
          />
        </UFormField>
        <UFormField label="Negatives per day">
          <UInput
            v-model.number="fields.negatives"
            type="number"
            min="0"
            max="100"
          />
        </UFormField>
        <UFormField label="Budget moves per day">
          <UInput
            v-model.number="fields.budgets"
            type="number"
            min="0"
            max="10"
          />
        </UFormField>
        <UFormField label="Maximum daily budget shift (%)">
          <UInput
            v-model.number="fields.maxDailyShiftPct"
            type="number"
            min="0"
            max="10"
            step="0.1"
          />
        </UFormField>
        <UFormField label="Maximum total daily budget">
          <UInput
            v-model.number="fields.maxTotalBudget"
            type="number"
            min="0"
            step="0.01"
          />
        </UFormField>
        <UFormField label="Testing target CPA">
          <UInput
            v-model.number="fields.targetCpa"
            type="number"
            min="0.01"
            step="0.01"
          />
        </UFormField>
        <UFormField label="Minimum wasted spend">
          <UInput
            v-model.number="fields.wasteMinSpend"
            type="number"
            min="0.01"
            step="0.01"
          />
        </UFormField>
      </div>
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-6">
      <h2 class="text-lg font-semibold">Brand and intent</h2>
      <UFormField
        label="Product context"
        description="Required for optional AI judgment."
      >
        <UTextarea
          v-model="fields.productContext"
          maxlength="2000"
          :rows="3"
          class="w-full"
        />
      </UFormField>
      <div class="grid gap-4 sm:grid-cols-3">
        <UFormField label="Own brand names" description="One name per line">
          <UTextarea v-model="fields.brandTerms" class="w-full" />
        </UFormField>
        <UFormField label="Competitor names" description="One name per line">
          <UTextarea v-model="fields.competitorNames" class="w-full" />
        </UFormField>
        <UFormField label="Blocked terms" description="One name per line">
          <UTextarea v-model="fields.blockedTerms" class="w-full" />
        </UFormField>
      </div>
    </GFrame>
    <UAlert v-if="error" color="error" role="alert" :title="error" />
    <p v-if="saved" role="status" class="text-success">Settings saved</p>
    <UButton type="submit" :loading="busy">Save settings</UButton>
  </form>
</template>
