<script setup lang="ts">
import { ref } from "vue";
import { z } from "zod";
import { id, warehouseSchema } from "../../settings-shared";
import { steps, type SetupStep } from "../../setup-shared";
import { gaSetupResult } from "../composables/useGaQuery";
const client = useGraphed();
const router = useRouter();
const cache = useNuxtApp().$graphedQueries;
const setup = useGaQuery("setup");
const setupState = useQueryState(setup);
type Values = {
  customerId: string;
  loginCustomerId: string;
  testing: string;
  winners: string;
  brand: string;
  warehouseSchema: string;
  productContext: string;
  reviewId: string;
};
const product = ref("");
function state(saved: z.output<typeof gaSetupResult>) {
  const { step, config } = saved;
  product.value = config.productContext;
  return {
    step: step === "done" ? null : step,
    values: {
      customerId: config.customerId,
      loginCustomerId: config.loginCustomerId,
      ...config.campaigns,
      warehouseSchema: config.warehouseSchema,
      productContext: config.productContext,
      reviewId: "",
    },
  };
}
const wizard = useSetupWizard<Values>({
  steps: [
    {
      id: "account",
      title: "Account",
      description:
        "Enter the IDs for the Google Ads account you want to review.",
      schema: z.object({
        customerId: id,
        loginCustomerId: id,
        productContext: z.string().trim().max(2000),
      }),
    },
    {
      id: "campaigns",
      title: "Campaigns",
      description:
        "Map Testing, Winners, and the read-only Brand campaign. Leave IDs blank if they aren’t ready yet.",
      schema: z.object({ testing: id, winners: id, brand: id }),
    },
    {
      id: "warehouse",
      title: "Warehouse",
      description: "Choose the synced Google Ads source for this account.",
      schema: z.object({ warehouseSchema }),
    },
    {
      id: "keywords",
      title: "Keywords",
      description:
        "Start with existing keywords or research additions for Testing.",
    },
    {
      id: "review",
      title: "First review",
      description:
        "Check the cost before running the first review. You’ll approve the resulting proposals from the dashboard.",
      schema: z.object({
        reviewId: z.string().min(1, "Run the first review before continuing."),
      }),
    },
  ],
  async load() {
    const current = setupState.value;
    if (current.state !== "success")
      throw new Error("Setup could not be loaded.");
    const saved = current.data;
    if (saved.step === "done") {
      cache.removeQueries(["google-ads/queries/setup"]);
      await router.replace("/google-ads");
    }
    return state(saved);
  },
  async save({ values }) {
    const current = wizard.state.value?.step;
    const step = z.enum(steps).exclude(["done"]).parse(current);
    const input = setupInput(step, values);
    const saved = gaSetupResult.parse(
      await client.call("google-ads/actions/save-setup", input),
    );
    cache.removeQueries(["google-ads/queries/setup"]);
    if (saved.step === "done") await router.replace("/google-ads");
    return state(saved);
  },
});
function setupInput(
  step: Exclude<SetupStep, "done">,
  values: Values,
): z.output<ReturnType<typeof z.json>> {
  switch (step) {
    case "account":
      return {
        step,
        customerId: values.customerId,
        loginCustomerId: values.loginCustomerId,
        productContext: values.productContext,
      };
    case "campaigns":
      return {
        step,
        campaigns: {
          testing: values.testing,
          winners: values.winners,
          brand: values.brand,
        },
      };
    case "warehouse":
      return { step, warehouseSchema: values.warehouseSchema };
    case "review":
      return { step, reviewId: values.reviewId };
    case "keywords":
      return { step };
  }
}
</script>

<template>
  <div class="mx-auto max-w-4xl space-y-7">
    <GPageHeader
      title="Set up Google Ads"
      description="Connect your campaign data and run a proposal-only review."
    />
    <Query :query="setup">
      <template #loading>
        <GFrame inner-class="space-y-6 p-4 sm:p-7">
          <SkeletonText :lines="4" label="Loading Google Ads setup" />
        </GFrame>
      </template>
      <template #default>
        <SetupWizard :wizard="wizard">
          <template #default="{ step, values }">
            <div v-if="step.id === 'account'" class="grid gap-4 sm:grid-cols-2">
              <UFormField label="Customer ID" name="customerId">
                <UInput
                  v-model="values.customerId"
                  inputmode="numeric"
                  placeholder="123-456-7890"
                  class="w-full"
                />
              </UFormField>
              <UFormField
                label="Manager account ID (optional)"
                name="loginCustomerId"
              >
                <UInput
                  v-model="values.loginCustomerId"
                  inputmode="numeric"
                  class="w-full"
                />
              </UFormField>
              <UFormField
                label="Product context (optional)"
                name="productContext"
                description="Describe what you sell to enable AI judgment for ambiguous terms."
                class="sm:col-span-2"
              >
                <UTextarea
                  v-model="values.productContext"
                  maxlength="2000"
                  :rows="3"
                  class="w-full"
                />
              </UFormField>
            </div>
            <div
              v-else-if="step.id === 'campaigns'"
              class="grid gap-4 sm:grid-cols-3"
            >
              <UFormField label="Testing campaign ID" name="testing">
                <UInput
                  v-model="values.testing"
                  inputmode="numeric"
                  class="w-full"
                />
              </UFormField>
              <UFormField label="Winners campaign ID" name="winners">
                <UInput
                  v-model="values.winners"
                  inputmode="numeric"
                  class="w-full"
                />
              </UFormField>
              <UFormField label="Brand campaign ID" name="brand">
                <UInput
                  v-model="values.brand"
                  inputmode="numeric"
                  class="w-full"
                />
              </UFormField>
            </div>
            <GaWarehouseSource
              v-else-if="step.id === 'warehouse'"
              v-model="values.warehouseSchema"
              label="Google Ads source"
            />
            <GaKeywordSetup v-else-if="step.id === 'keywords'" />
            <div v-else-if="step.id === 'review'" class="space-y-3">
              <GaReviewRunner
                inline
                :ai-available="Boolean(product)"
                @complete="
                  (id) => {
                    values.reviewId = id;
                  }
                "
              />
              <UFormField name="reviewId">
                <input v-model="values.reviewId" type="hidden" />
              </UFormField>
            </div>
          </template>
          <template #complete>
            <NuxtLink to="/google-ads">Open Google Ads</NuxtLink>
          </template>
        </SetupWizard>
      </template>
    </Query>
  </div>
</template>
