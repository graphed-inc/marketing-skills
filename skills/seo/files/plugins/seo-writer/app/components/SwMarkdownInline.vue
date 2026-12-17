<script setup lang="ts">
import type { parseMarkdown } from "../utils/sw-markdown";

type InlineBlock = Extract<
  ReturnType<typeof parseMarkdown>[number],
  { type: "paragraph" }
>;
defineProps<{ tokens: InlineBlock["inline"] }>();
</script>

<template>
  <template v-for="(token, index) in tokens" :key="index">
    <a
      v-if="token.type === 'link'"
      :href="token.href"
      target="_blank"
      rel="noopener noreferrer"
      class="rounded-sm bg-ember/10 px-0.5 font-medium text-ember-ink underline decoration-ember/60 underline-offset-3"
      >{{ token.text }}</a
    >
    <strong v-else-if="token.type === 'strong'">{{ token.text }}</strong>
    <em v-else-if="token.type === 'em'">{{ token.text }}</em>
    <code v-else-if="token.type === 'code'" class="rounded bg-ink/5 px-1">{{
      token.text
    }}</code>
    <template v-else>{{ token.text }}</template>
  </template>
</template>
