<script setup lang="ts">
import { computed } from "vue";
import type { Competitor } from "../../inputs";
import { emptyCompetitor, type Lookup } from "../utils/as-setup";

const props = defineProps<{
  candidates?: Lookup["candidates"];
  showAccounts?: boolean;
  lockIdentity?: boolean;
}>();
const competitors = defineModel<Competitor[]>({ required: true });
const matches = computed(
  () => new Map(props.candidates?.map((row) => [row.competitor.domain, row])),
);
const fieldClass =
  "w-full rounded-lg border border-ink/15 bg-paper px-3 py-2 text-sm";
function update(index: number, field: "name" | "domain" | "googleAdvertiserId" | "linkedinCompany", event: Event) {
  if (
    !(
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLSelectElement
    )
  )
    return;
  const value = event.target.value;
  competitors.value = competitors.value.map((company, position) => {
    if (position !== index) return company;
    if (field === "domain" && value !== company.domain)
      return { name: company.name, domain: value };
    return {
      ...company,
      [field]:
        field === "name" || field === "domain" ? value : value || undefined,
    };
  });
}
function updateMetaPages(index: number, metaPageIds: string[]) {
  competitors.value = competitors.value.map((company, position) =>
    position === index ? { ...company, metaPageId: undefined, metaPageIds } : company,
  );
}
</script>

<template>
  <div class="space-y-3">
    <fieldset
      v-for="(company, index) in competitors"
      :key="index"
      class="min-w-0 space-y-3 rounded-xl border border-ink/10 p-3 sm:p-4"
    >
      <legend class="max-w-full px-1 text-sm font-semibold">
        {{ company.name || `Competitor ${index + 1}` }}
      </legend>
      <div v-if="!lockIdentity" class="grid gap-3 sm:grid-cols-2">
        <label class="grid gap-1 text-sm">
          Competitor {{ index + 1 }} name
          <input
            :value="company.name"
            :class="fieldClass"
            maxlength="120"
            @input="update(index, 'name', $event)"
          />
        </label>
        <label class="grid gap-1 text-sm">
          Competitor {{ index + 1 }} domain
          <input
            :value="company.domain"
            :class="fieldClass"
            maxlength="253"
            placeholder="example.com"
            @input="update(index, 'domain', $event)"
          />
        </label>
      </div>
      <div v-if="showAccounts" class="grid gap-3 sm:grid-cols-2">
        <AsMetaPageFields
          :key="company.domain"
          :company="company"
          :match="matches.get(company.domain)"
          @change="updateMetaPages(index, $event)"
        />
        <label class="grid gap-1 text-sm">
          Competitor {{ index + 1 }} Google advertiser
          <select
            v-if="matches.get(company.domain)?.google.length"
            :aria-label="`Competitor ${index + 1} Google advertiser`"
            :value="company.googleAdvertiserId || ''"
            :class="fieldClass"
            @change="update(index, 'googleAdvertiserId', $event)"
          >
            <option value="">Look up by domain</option>
            <option
              v-if="
                company.googleAdvertiserId &&
                !matches
                  .get(company.domain)
                  ?.google.some(({ id }) => id === company.googleAdvertiserId)
              "
              :value="company.googleAdvertiserId"
            >
              Keep {{ company.googleAdvertiserId }}
            </option>
            <option
              v-for="option in matches.get(company.domain)?.google"
              :key="option.id"
              :value="option.id"
            >
              {{ option.name }} · {{ option.id
              }}{{ option.region ? ` · ${option.region}` : "" }}
            </option>
          </select>
          <input
            v-else
            :value="company.googleAdvertiserId"
            :class="fieldClass"
            maxlength="300"
            placeholder="Use competitor domain"
            @input="update(index, 'googleAdvertiserId', $event)"
          />
        </label>
        <label class="grid gap-1 text-sm">
          LinkedIn company
          <input
            :value="company.linkedinCompany"
            :class="fieldClass"
            maxlength="120"
            :placeholder="company.name || 'Use competitor name'"
            @input="update(index, 'linkedinCompany', $event)"
          />
        </label>
      </div>
      <p
        v-for="(error, warning) in matches.get(company.domain)?.errors"
        :key="warning"
        class="break-all text-sm text-error"
      >
        {{ error }}
      </p>
      <UButton
        v-if="!lockIdentity && competitors.length > 2"
        type="button"
        color="neutral"
        variant="outline"
        size="sm"
        :aria-label="`Remove competitor ${index + 1}`"
        @click="
          competitors = competitors.filter((_, position) => position !== index)
        "
      >
        Remove
      </UButton>
    </fieldset>
    <UButton
      v-if="!lockIdentity && competitors.length < 6"
      type="button"
      variant="outline"
      @click="competitors = [...competitors, emptyCompetitor()]"
    >
      Add competitor
    </UButton>
  </div>
</template>
