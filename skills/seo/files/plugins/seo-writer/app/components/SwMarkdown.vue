<script setup lang="ts">
import { computed } from "vue";
import { parseMarkdown } from "../utils/sw-markdown";

const props = defineProps<{ source: string }>();
const blocks = computed(() => parseMarkdown(props.source));
</script>

<template>
  <article class="space-y-4 leading-7 wrap-anywhere">
    <template v-for="(block, index) in blocks" :key="index">
      <component
        :is="`h${Math.max(2, block.level)}`"
        v-if="block.type === 'heading'"
        class="mt-8 leading-tight font-semibold text-highlighted"
        :class="block.level <= 2 ? 'text-xl sm:text-2xl' : 'text-lg'"
      >
        <SwMarkdownInline :tokens="block.inline" />
      </component>
      <p v-else-if="block.type === 'paragraph'">
        <SwMarkdownInline :tokens="block.inline" />
      </p>
      <component
        :is="block.ordered ? 'ol' : 'ul'"
        v-else-if="block.type === 'list'"
        class="space-y-1 pl-6"
        :class="block.ordered ? 'list-decimal' : 'list-disc'"
      >
        <li v-for="(item, itemIndex) in block.items" :key="itemIndex">
          <SwMarkdownInline :tokens="item" />
        </li>
      </component>
      <pre
        v-else
        class="overflow-x-auto rounded-lg bg-ink/5 p-4 text-sm"
      ><code>{{ block.text }}</code></pre>
    </template>
  </article>
</template>
