<script setup lang="ts">
import type { BoardConfig } from "../../inputs";
import { useDbBoardRefresh } from "../composables/useDbRefresh";

const props = defineProps<{
  config: BoardConfig;
  start?: string;
  end?: string;
}>();
const selection = () => {
  const { groupBy, ...config } = props.config;
  return {
    config: { ...config, ...(groupBy && { groupBy }) },
    ...(props.start && props.end ? { start: props.start, end: props.end } : {}),
  };
};
// Draft previews can backfill from the warehouse. Keep that work off SSR.
const board = useDbQuery("board", selection, { ssr: false });
const { refresh, pending, refreshFailed } = useDbBoardRefresh(board, selection);
</script>

<template>
  <Query :query="board">
    <template #loading><DbBoardSkeleton preview /></template>
    <template #default="{ data, refreshing }">
      <div :aria-busy="refreshing || pending">
        <DbBoardFreshness
          v-if="data.status !== 'missing'"
          :as-of="data.asOf"
          :failed="refreshFailed"
          @retry="refresh"
        />
        <DbBoardResult :data="data" preview @retry="refresh" />
      </div>
    </template>
  </Query>
</template>
