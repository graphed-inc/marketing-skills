<script setup lang="ts">
import { replyModeLabel, type ReplyMode } from "../../playbook-shared";

defineProps<{ mode: ReplyMode }>();
</script>

<template>
  <GPill
    :tone="
      mode === 'auto-send' ? 'ember' : mode === 'draft' ? 'success' : 'neutral'
    "
  >
    {{ replyModeLabel(mode) }}
  </GPill>
</template>
