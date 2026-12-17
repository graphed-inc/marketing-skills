<script setup lang="ts">
import type { Link } from "../../brief-shared";
import { webUrl } from "../utils/sw-data";

defineProps<{ links: Link[]; title: string }>();
</script>

<template>
  <section>
    <h3 class="text-base font-semibold text-highlighted">{{ title }}</h3>
    <ul v-if="links.length" class="mt-2 divide-y divide-ink/10">
      <li
        v-for="link in links"
        :key="link.url"
        class="space-y-1 py-2.5 text-sm"
      >
        <div class="font-medium">{{ link.anchor }}</div>
        <div class="text-muted">{{ link.section }}</div>
        <a
          v-if="webUrl(link.url)"
          :href="webUrl(link.url)"
          target="_blank"
          rel="noopener noreferrer"
          class="block wrap-anywhere text-ember-ink underline"
          >{{ link.url }}</a
        >
        <span v-else class="block wrap-anywhere text-muted">{{
          link.url
        }}</span>
      </li>
    </ul>
    <p v-else class="mt-2 text-sm text-muted">No recommendations.</p>
  </section>
</template>
