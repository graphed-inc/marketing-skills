<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";

const props = defineProps<{ asOf?: string; failed: boolean }>();
defineEmits<{ retry: [] }>();
const now = ref<number>();
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  now.value = Date.now();
  timer = setInterval(() => {
    now.value = Date.now();
  }, 30_000);
});
onUnmounted(() => clearInterval(timer));
const relative = computed(() => {
  if (!props.asOf) return "";
  if (now.value === undefined)
    return `${props.asOf.slice(0, 10)} ${props.asOf.slice(11, 16)} UTC`;
  const minutes = Math.max(
    0,
    Math.floor((now.value - Date.parse(props.asOf)) / 60_000),
  );
  if (minutes === 0) return "just now";
  const format = new Intl.RelativeTimeFormat("en");
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 1440) return format.format(-Math.floor(minutes / 60), "hour");
  return format.format(-Math.floor(minutes / 1440), "day");
});
</script>

<template>
  <p v-if="asOf" class="mb-2 text-xs text-ink/55">
    Updated <time :datetime="asOf">{{ relative }}</time>
  </p>
  <p v-if="failed" role="alert" class="mb-2 text-sm text-ink/65">
    Board data could not be refreshed.
    <UButton variant="link" @click="$emit('retry')">Try again</UButton>
  </p>
</template>
