<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { z } from "zod";
import { sections } from "../../domain-shared";
import { savedSetup } from "../../settings-shared";
import { obQuerySchemas } from "../composables/useObQuery";

const props = defineProps<{
  section: (typeof sections)[number];
  campaignId?: string;
}>();
const router = useRouter();
const setup = useObQuery("setup", savedSetup);
const setupState = useQueryState(setup);
const campaigns = useObQuery("campaigns", obQuerySchemas.campaigns);
const campaignState = useQueryState(campaigns);
const active = computed(() => {
  const result = campaignState.value;
  return result.state === "success"
    ? result.data.find(({ id }) => id === props.campaignId)
    : undefined;
});
const keepEmptyCampaigns = () => false;
const refreshSetup = () => setup.refetch().catch(() => undefined);
const refreshCampaigns = () => campaigns.refetch().catch(() => undefined);
watch(
  setupState,
  (result) => {
    if (result.state === "success" && result.data.step !== "done")
      void router.replace("/outbound/setup");
  },
  { immediate: true },
);

const { start, busy, error } = useObRun();
const syncMessage = ref("");
const syncResult = z.object({
  synced: z.number(),
  messages: z.number().optional(),
  truncated: z.boolean().optional(),
});
async function sync() {
  syncMessage.value = "";
  const reply = await start("start-sync", {});
  if (!reply) return;
  const result = syncResult.parse(reply.result);
  syncMessage.value = `Synced ${result.synced} campaigns${result.messages === undefined ? "" : ` and ${result.messages} messages`}.${result.truncated ? " Instantly has more results than this connection can page through." : ""}`;
  await refreshCampaigns();
}
</script>

<template>
  <Query :query="setup">
    <template #loading>
      <ObWorkspaceSkeleton
        :section="section.id"
        :detail="Boolean(campaignId)"
      />
    </template>
    <template #default="{ data: saved }">
      <ObWorkspaceSkeleton
        v-if="saved.step !== 'done'"
        :section="section.id"
        :detail="Boolean(campaignId)"
        label="Opening Outbound setup"
      />
      <div v-else class="mx-auto w-full max-w-7xl min-w-0 space-y-5">
        <GPageHeader
          :title="active?.name ?? section.label"
          :description="
            section.id === 'campaigns' && !campaignId
              ? 'Review Instantly activity and control how each campaign replies.'
              : undefined
          "
        >
          <template v-if="section.id === 'campaigns' && !campaignId" #actions>
            <UButton icon="i-lucide-refresh-cw" :loading="busy" @click="sync">
              Sync Instantly
            </UButton>
          </template>
        </GPageHeader>
        <nav
          aria-label="Outbound sections"
          class="-mx-1 flex max-w-full flex-wrap gap-1 border-b border-ink/10 px-1 pb-2"
        >
          <NuxtLink
            v-for="item in sections"
            :key="item.id"
            rel="noopener noreferrer"
            :to="item.id === 'campaigns' ? '/outbound' : '/outbound/' + item.id"
            :aria-current="section.id === item.id ? 'page' : undefined"
            class="rounded-md px-3 py-2 text-sm hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-ember"
            :class="
              section.id === item.id
                ? 'bg-ink/5 font-semibold text-ink'
                : 'text-ink/65'
            "
          >
            {{ item.label }}
          </NuxtLink>
        </nav>

        <UAlert v-if="error" color="error" :title="error" />
        <p v-if="syncMessage" role="status" class="text-sm text-success">
          {{ syncMessage }}
        </p>
        <ObUsage v-if="section.id === 'usage'" />
        <Query v-else :query="campaigns" :is-empty="keepEmptyCampaigns">
          <template #loading>
            <ObWorkspaceSkeleton
              :section="section.id"
              :detail="Boolean(campaignId)"
              body-only
            />
          </template>
          <template #default="{ data: rows }">
            <template v-if="campaignId">
              <template v-if="active">
                <ObModeBanner :name="active.name" :mode="active.mode" />
                <ObCampaigns :campaigns="[active]" />
                <div class="flex flex-wrap gap-2">
                  <UButton
                    rel="noopener noreferrer"
                    :to="{
                      path: '/outbound/unibox',
                      query: { campaign: campaignId },
                    }"
                    variant="outline"
                  >
                    Open Unibox
                  </UButton>
                  <UButton
                    rel="noopener noreferrer"
                    :to="{
                      path: '/outbound/playbooks',
                      query: { campaign: campaignId },
                    }"
                    variant="outline"
                  >
                    Open playbook
                  </UButton>
                  <UButton
                    rel="noopener noreferrer"
                    :to="{
                      path: '/outbound/leads',
                      query: { campaign: campaignId },
                    }"
                    variant="outline"
                  >
                    View leads
                  </UButton>
                  <UButton
                    rel="noopener noreferrer"
                    :to="{
                      path: '/outbound/settings',
                      query: { campaign: campaignId },
                    }"
                    variant="outline"
                  >
                    Reply settings
                  </UButton>
                </div>
              </template>
              <GEmptyState
                v-else
                title="Campaign unavailable"
                description="Return to Campaigns to choose a synced campaign."
              >
                <UButton to="/outbound" variant="outline"
                  >
Open Campaigns
</UButton
                >
              </GEmptyState>
            </template>
            <ObCampaigns
              v-else-if="section.id === 'campaigns'"
              :campaigns="rows"
            />
            <ObUnibox v-else-if="section.id === 'unibox'" :campaigns="rows" />
            <ObPlaybooks
              v-else-if="section.id === 'playbooks'"
              :campaigns="rows"
            />
            <ObLeads v-else-if="section.id === 'leads'" :campaigns="rows" />
            <ObSends v-else-if="section.id === 'sends'" :campaigns="rows" />
            <ObSettings
              v-else
              :campaigns="rows"
              :config="saved.config"
              @saved="refreshSetup"
              @mode-changed="refreshCampaigns"
            />
          </template>
        </Query>
      </div>
    </template>
  </Query>
</template>
