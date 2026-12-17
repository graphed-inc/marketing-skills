<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { z } from "zod";
import { draftFailurePrefix } from "../../domain-shared";
import { obQuerySchemas, type ObCampaign } from "../composables/useObQuery";

const props = defineProps<{ id: string; campaigns: ObCampaign[] }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const client = useGraphed();
const thread = useObQuery("thread", obQuerySchemas.thread, () => ({
  id: props.id,
}));
const state = useQueryState(thread);
const { quote, busy, error, estimate, start, perform, run, reset } = useObRun();
const draft = computed(() =>
  state.value.state === "success" ? state.value.data.draft : undefined,
);
const failed = computed(
  () =>
    draft.value?.status === "blocked" &&
    draft.value.guard?.startsWith(draftFailurePrefix),
);
const inbound = computed(() =>
  state.value.state === "success"
    ? state.value.data.messages.at(-1)
    : undefined,
);
const refetch = () => thread.refetch().catch(() => undefined);
const campaign = computed(() =>
  props.campaigns.find(({ id }) => id === inbound.value?.campaignId),
);
const body = ref("");
const subject = ref("");
const sendOpen = ref(false);
const notice = ref("");
const delivery = z.object({ state: z.string(), reason: z.string().optional() });
watch(
  draft,
  (value) => {
    body.value = value?.body ?? "";
    subject.value = value?.subject ?? "";
  },
  { immediate: true },
);

async function changeDraft(action: "approve-draft" | "discard-draft") {
  const id = draft.value?.id;
  if (!id) return;
  await perform(async () => {
    const input: z.output<ReturnType<typeof z.json>> =
      action === "approve-draft"
        ? { id, subject: subject.value, body: body.value }
        : { id };
    await client.call(`outbound/actions/${action}`, input);
    await refetch();
    emit("changed");
  });
}

async function send() {
  const id = draft.value?.id;
  if (!id || !sendOpen.value || draft.value?.status !== "approved") return;
  const reply = await start("start-send", { id });
  if (!reply) return;
  const result = delivery.safeParse(reply.result);
  notice.value = result.success
    ? (result.data.reason ??
      (result.data.state === "sent"
        ? "Reply sent."
        : `Delivery status: ${result.data.state}.`))
    : "Delivery status updated.";
  sendOpen.value = false;
  await refetch();
  emit("changed");
}

async function createDraft() {
  const reply = await run();
  if (!reply) return;
  const result = z.object({ action: z.string() }).safeParse(reply.result);
  if (result.success && result.data.action === "budget")
    notice.value = "The daily AI credit limit has been reached.";
  await refetch();
  emit("changed");
}
</script>

<template>
  <section aria-label="Thread" class="min-w-0 space-y-4 p-3 sm:p-5">
    <div
      class="flex items-center justify-between gap-3 border-b border-ink/10 pb-3"
    >
      <Query :query="thread">
        <template #loading>
          <div class="min-w-0 flex-1 space-y-1">
            <Skeleton decorative class="h-7 w-3/5" />
            <Skeleton decorative class="h-5 w-2/5" />
          </div>
        </template>
        <template #default>
          <div class="min-w-0">
            <h2 class="break-words text-lg font-semibold">
              {{ inbound?.subject || "(No subject)" }}
            </h2>
            <p v-if="inbound" class="break-all text-sm text-ink/65">
              {{ inbound.leadEmail }}
            </p>
          </div>
        </template>
        <template #empty
          >
<h2 class="text-lg font-semibold">Thread</h2>
</template
        >
        <template #error
          >
<h2 class="text-lg font-semibold">Thread</h2>
</template
        >
      </Query>
      <UButton
        variant="ghost"
        color="neutral"
        icon="i-lucide-arrow-left"
        @click="emit('close')"
      >
        Back<span class="sr-only"> to threads</span>
      </UButton>
    </div>
    <Query :query="thread">
      <template #loading>
        <div
          class="space-y-2"
          role="status"
          aria-label="Loading conversation"
          aria-busy="true"
        >
          <div
            v-for="message in 2"
            :key="message"
            class="space-y-2 rounded-xl border border-ink/10 p-3"
          >
            <Skeleton decorative class="h-4 w-40" />
            <SkeletonText decorative :lines="3" />
          </div>
        </div>
      </template>
      <template #empty>
        <GEmptyState
          title="Thread unavailable"
          description="Return to the thread list and choose another conversation."
        />
      </template>
      <template #default="{ data, refreshing }">
        <ObModeBanner
          v-if="campaign"
          :name="campaign.name"
          :mode="campaign.mode"
        />
        <UAlert v-if="error" color="error" :title="error" />
        <p v-if="notice" role="status" class="text-sm">{{ notice }}</p>
        <div
          :aria-busy="refreshing"
          class="max-h-[24rem] space-y-2 overflow-y-auto"
        >
          <article
            v-for="message in data.messages"
            :key="message.id"
            class="rounded-xl border border-ink/10 p-3"
            :class="{ 'bg-ink/3': message.direction === 'outbound' }"
          >
            <header
              class="mb-2 flex flex-wrap items-start gap-x-2 gap-y-1 text-xs"
            >
              <span class="font-semibold">{{
                message.direction === "outbound" ? "Sent" : "Received"
              }}</span>
              <span class="break-all text-ink/65">{{ message.from }}</span>
            </header>
            <p
              class="whitespace-pre-wrap break-words text-sm leading-relaxed [overflow-wrap:anywhere]"
            >
              {{ message.body }}
            </p>
          </article>
        </div>
        <section
          v-if="draft"
          class="space-y-3 rounded-xl border border-ink/10 bg-ink/2 p-3 sm:p-4"
          aria-label="Reply draft"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-sm font-semibold">Reply draft</h3>
            <GPill :tone="draft.status === 'blocked' ? 'ember' : 'neutral'">
              {{ failed ? "Generation failed" : draft.status }}
            </GPill>
          </div>
          <UAlert
            v-if="draft.guard"
            color="warning"
            variant="subtle"
            :title="draft.guard"
          />
          <UAlert
            v-else-if="data.send?.state === 'reserved'"
            color="warning"
            variant="subtle"
            title="Delivery unverified"
            description="Check Instantly for this reply before responding separately."
          />
          <template v-if="draft.body">
            <UFormField label="Reply subject">
              <UInput
                v-model="subject"
                :readonly="draft.status !== 'drafted'"
                maxlength="240"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Reply body">
              <UTextarea
                v-model="body"
                :readonly="draft.status !== 'drafted'"
                :rows="4"
                maxlength="8000"
                class="w-full"
              />
            </UFormField>
          </template>
          <div
            v-if="
              !data.send &&
              (draft.status === 'drafted' || draft.status === 'approved')
            "
            class="flex flex-wrap gap-2"
          >
            <UButton
              v-if="draft.status === 'drafted'"
              :disabled="!body.trim()"
              :loading="busy"
              @click="changeDraft('approve-draft')"
            >
              Approve
            </UButton>
            <UButton
              v-if="draft.status === 'approved'"
              :disabled="campaign?.mode === 'off'"
              :loading="busy"
              icon="i-lucide-send"
              @click="sendOpen = true"
            >
              Send
            </UButton>
            <UButton
              variant="ghost"
              color="neutral"
              :disabled="busy"
              @click="changeDraft('discard-draft')"
            >
              Discard
            </UButton>
          </div>
        </section>
        <template
          v-if="
            inbound?.direction === 'inbound' &&
            (!draft || (failed && !data.send))
          "
        >
          <p v-if="inbound.guard" class="text-sm font-medium text-ember-ink">
            {{ inbound.guard }}
          </p>
          <UButton
            v-else-if="campaign?.managed && campaign.mode !== 'off'"
            icon="i-lucide-sparkles"
            variant="outline"
            :loading="busy"
            @click="
              estimate(
                'start-draft',
                { threadId: id },
                { count: 1, threadId: id },
              )
            "
          >
            {{ draft ? "Retry draft" : "Draft reply" }}
          </UButton>
          <ObAiGate
            :label="quote"
            :busy="busy"
            @run="createDraft"
            @cancel="reset"
          />
        </template>

        <UModal
          v-model:open="sendOpen"
          title="Send this reply?"
          description="Instantly will email this recipient from the inbox that received their message."
        >
          <template #body>
            <div class="space-y-3 text-sm">
              <p class="break-all font-medium">{{ inbound?.leadEmail }}</p>
              <p class="break-words font-semibold">{{ draft?.subject }}</p>
              <p
                class="max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {{ draft?.body }}
              </p>
              <UAlert v-if="error" color="error" :title="error" />
            </div>
          </template>
          <template #footer>
            <UButton
              color="neutral"
              variant="outline"
              :disabled="busy"
              @click="sendOpen = false"
            >
              Cancel
            </UButton>
            <UButton :loading="busy" @click="send">Confirm send</UButton>
          </template>
        </UModal>
      </template>
    </Query>
  </section>
</template>
