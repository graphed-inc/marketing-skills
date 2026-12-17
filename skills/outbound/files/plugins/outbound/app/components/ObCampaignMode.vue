<script setup lang="ts">
import { ref, watch } from "vue";
import { AUTO_SEND_CONFIRMATION } from "../../settings-shared";
import type { ReplyMode } from "../../playbook-shared";
import type { ObCampaign } from "../composables/useObQuery";

const props = defineProps<{ campaign: ObCampaign }>();
const emit = defineEmits<{ changed: [] }>();
const client = useGraphed();
const { perform, busy, error } = useObRun();
const cap = ref(props.campaign.dailySendCap);
const typed = ref("");
const open = ref(false);
watch(
  () => props.campaign.dailySendCap,
  (value) => {
    cap.value = value;
  },
);
watch(open, (value) => {
  if (!value) typed.value = "";
});

async function save(mode: ReplyMode) {
  if (
    mode === "auto-send" &&
    (!open.value || typed.value !== AUTO_SEND_CONFIRMATION)
  )
    return;
  await perform(async () => {
    await client.call("outbound/actions/set-reply-mode", {
      campaignId: props.campaign.id,
      mode,
      dailySendCap: cap.value,
      ...(mode === "auto-send" ? { confirmation: typed.value } : {}),
    });
    open.value = false;
    emit("changed");
  });
}
</script>

<template>
  <GFrame inner-class="space-y-3 p-3 sm:p-4">
    <ObModeBanner :name="campaign.name" :mode="campaign.mode" />
    <UAlert v-if="error && !open" color="error" :title="error" />
    <div class="flex flex-wrap items-end gap-2">
      <UFormField label="Daily send cap">
        <UInput
          v-model.number="cap"
          type="number"
          :min="1"
          :max="100"
          class="w-28"
        />
      </UFormField>
      <UButton
        variant="outline"
        color="neutral"
        :disabled="
          busy || (campaign.mode === 'off' && cap === campaign.dailySendCap)
        "
        @click="save('off')"
        >
{{ campaign.mode === "off" ? "Save cap" : "Turn off" }}
</UButton
      >
      <UButton
        variant="outline"
        color="neutral"
        :disabled="
          busy || (campaign.mode === 'draft' && cap === campaign.dailySendCap)
        "
        @click="save('draft')"
        >
{{
          campaign.mode === "draft" ? "Save cap" : "Use draft mode"
        }}
</UButton
      >
      <UButton
        variant="soft"
        :disabled="
          busy ||
          (campaign.mode === 'auto-send' && cap === campaign.dailySendCap)
        "
        @click="open = true"
        >
{{
          campaign.mode === "auto-send"
            ? "Update auto-send cap"
            : "Enable auto-send"
        }}
</UButton
      >
    </div>
    <UModal
      v-model:open="open"
      title="Enable auto-send?"
      :description="
        campaign.name +
        ' will email real people without review when scheduled sync is on.'
      "
    >
      <template #body>
        <div class="space-y-3">
          <p class="text-sm">
            Up to {{ cap }} replies per UTC day from this campaign.
          </p>
          <UFormField :label="'Type ' + AUTO_SEND_CONFIRMATION">
            <UInput
              v-model="typed"
              autocomplete="off"
              spellcheck="false"
              class="w-full"
            />
          </UFormField>
          <UAlert v-if="error" color="error" :title="error" />
        </div>
      </template>
      <template #footer>
        <UButton
          variant="outline"
          color="neutral"
          :disabled="busy"
          @click="open = false"
          >
Cancel
</UButton
        >
        <UButton
          :loading="busy"
          :disabled="typed !== AUTO_SEND_CONFIRMATION"
          @click="save('auto-send')"
          >
Confirm auto-send
</UButton
        >
      </template>
    </UModal>
  </GFrame>
</template>
