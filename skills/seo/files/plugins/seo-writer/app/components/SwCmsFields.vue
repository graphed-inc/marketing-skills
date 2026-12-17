<script setup lang="ts">
import type { WriterSettings } from "../../inputs";

const cms = defineModel<WriterSettings["cms"]>("cms", { required: true });
const connection = defineModel<string>("connection", { required: true });
</script>

<template>
  <div class="space-y-3">
    <label class="grid max-w-sm gap-1 text-sm font-medium">
      Draft destination
      <select
        v-model="cms"
        class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2"
      >
        <option value="none">None</option>
        <option value="wordpress">WordPress</option>
      </select>
    </label>
    <label
      v-if="cms === 'wordpress'"
      class="grid max-w-sm gap-1 text-sm font-medium"
    >
      Connection name
      <input
        v-model="connection"
        type="text"
        required
        maxlength="63"
        pattern="[a-z][a-z0-9\-]*"
        placeholder="my-wordpress"
        class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2 font-normal"
      />
    </label>
    <p v-if="cms === 'wordpress'" class="text-sm text-muted">
      Use an external-service connection authorized to create WordPress drafts.
    </p>
    <p class="text-sm text-muted">
      Ghost needs a relay and is not available yet.
    </p>
  </div>
</template>
