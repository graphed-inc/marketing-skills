<script setup lang="ts">
const brandVoice = defineModel<string>("brandVoice", { required: true });
const audience = defineModel<string>("audience", { required: true });
const cta = defineModel<string>("cta", { required: true });
const avoid = defineModel<string>("avoid", { required: true });
const sitemapUrl = defineModel<string>("sitemapUrl", { required: true });
const fieldClass =
  "w-full rounded-lg border border-ink/15 bg-paper px-3 py-2 font-normal";
</script>

<template>
  <div class="grid gap-3 sm:grid-cols-2">
    <label class="grid gap-1 text-sm font-medium"
      >Brand voice<textarea
        v-model="brandVoice"
        :class="fieldClass"
        rows="3"
        maxlength="2000"
      />
    </label>
    <label class="grid gap-1 text-sm font-medium"
      >Audience<textarea
        v-model="audience"
        :class="fieldClass"
        rows="3"
        maxlength="2000"
      />
    </label>
    <label class="grid gap-1 text-sm font-medium"
      >Call to action<textarea
        v-model="cta"
        :class="fieldClass"
        rows="2"
        maxlength="1000"
      />
    </label>
    <label class="grid gap-1 text-sm font-medium"
      >Avoid list<textarea
        v-model="avoid"
        :class="fieldClass"
        rows="2"
        maxlength="2000"
      />
    </label>
    <label class="grid gap-1 text-sm font-medium sm:col-span-2"
      >Sitemap URL<input
        v-model="sitemapUrl"
        type="url"
        placeholder="https://example.com/sitemap.xml"
        :class="fieldClass"
    /></label>
  </div>
</template>
