<script setup lang="ts">
import { computed } from "vue";
import { availableEngines, engineConfigs } from "../../engines-shared";
import { engine, type Engine } from "../../inputs";
import { engineNames } from "../utils/ais-data";

const chosen = defineModel<Engine[]>("engines", { required: true });
const selectable = computed({
  get: () => availableEngines(chosen.value),
  set: (value) => {
    chosen.value = value;
  },
});
const limit = defineModel<number>("limit", { required: true });
</script>

<template>
  <div class="space-y-4">
    <fieldset class="space-y-3">
      <legend class="font-medium">Engines</legend>
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label
          v-for="key in engine.options"
          :key="key"
          class="flex min-w-0 items-center gap-2 rounded-lg border border-ink/10 px-3 py-2 text-sm"
        >
          <input
            v-model="selectable"
            type="checkbox"
            :value="key"
            :disabled="!engineConfigs[key].available"
            class="accent-ember"
          />
          <span
            >{{ engineNames[key]
            }}<template v-if="!engineConfigs[key].available">
              (not available yet)</template
            ></span
          >
        </label>
      </div>
    </fieldset>
    <UFormField label="Daily credit limit" name="dailyCreditLimit">
      <UInput
        v-model.number="limit"
        type="number"
        :min="1"
        :max="100000"
        class="w-full sm:max-w-40"
      />
    </UFormField>
  </div>
</template>
