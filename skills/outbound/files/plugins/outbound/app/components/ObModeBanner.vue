<script setup lang="ts">
import type { ReplyMode } from "../../playbook-shared";

defineProps<{ name: string; mode: ReplyMode }>();
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-ink/10 bg-ink/2 px-4 py-3 text-sm"
    :class="{ 'border-ember/40 bg-ember/10': mode === 'auto-send' }"
  >
    <div class="min-w-0">
      <p class="break-words font-semibold">{{ name }}</p>
      <p class="text-ink/65">
        {{
          mode === "auto-send"
            ? "Scheduled runs may email real people without review."
            : mode === "draft"
              ? "A person approves and confirms each reply before it’s sent."
              : "Reply drafting and delivery are disabled."
        }}
      </p>
    </div>
    <ObModePill :mode="mode" />
  </div>
</template>
