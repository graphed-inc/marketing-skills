<script setup lang="ts">
const props = defineProps<{ competitors: string[] }>();
const selected = defineModel<string[] | undefined>("selected");
const barrierTop = defineModel<number>("barrierTop", { required: true });

function setCompetitor(domain: string, checked: boolean) {
  const current = selected.value ?? props.competitors;
  selected.value = checked
    ? [...current, domain]
    : current.filter((competitor) => competitor !== domain);
}
</script>

<template>
  <fieldset class="space-y-2">
    <legend class="text-sm font-medium">Competitors to research</legend>
    <UCheckbox
      v-for="domain in competitors"
      :key="domain"
      :label="domain"
      :model-value="(selected ?? competitors).includes(domain)"
      :disabled="
        (selected ?? competitors).length === 1 &&
        (selected ?? competitors).includes(domain)
      "
      @update:model-value="setCompetitor(domain, $event === true)"
    />
  </fieldset>
  <UFormField label="Opportunities to check for backlink difficulty">
    <USelect
      v-model="barrierTop"
      :items="Array.from({ length: 21 }, (_, index) => index)"
    />
  </UFormField>
</template>
