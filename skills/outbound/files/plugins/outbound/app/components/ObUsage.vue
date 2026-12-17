<script setup lang="ts">
import { obQuerySchemas } from "../composables/useObQuery";
const usage = useObQuery("usage", obQuerySchemas.usage);
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const date = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});
const dateLabel = (value: string) =>
  Number.isNaN(Date.parse(value)) ? "—" : date.format(new Date(value));
function billedCredits(rows: { credits: number | null }[]) {
  const billed = rows.flatMap(({ credits }) =>
    credits === null ? [] : [credits],
  );
  return billed.length
    ? billed.reduce((sum, credits) => sum + credits, 0)
    : null;
}
const labels: Record<string, string> = {
  "llm:reply": "Reply draft",
  "llm:starter": "Starter playbook",
  "llm:sample": "Playbook test",
};
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-ink/65">
      AI usage for the last 30 days. Instantly calls are not billed by Graphed.
    </p>
    <Query :query="usage">
      <template #loading>
        <div class="space-y-4">
          <div class="grid max-w-lg grid-cols-2 gap-3">
            <SkeletonStat label="Loading AI credits" />
            <SkeletonStat label="Loading AI calls" />
          </div>
          <ObTableSkeleton
            :columns="4"
            label="Loading AI usage"
            class="[&_table]:min-w-[32rem]"
          />
        </div>
      </template>
      <template #default="{ data, refreshing }">
        <div class="grid max-w-lg grid-cols-2 gap-3">
          <KpiTile label="AI credits" :value="billedCredits(data)" />
          <KpiTile label="AI calls" :value="data.length" />
        </div>
        <GFrame :aria-busy="refreshing" inner-class="overflow-hidden">
          <div class="overflow-x-auto">
            <table class="w-full min-w-[32rem] text-left text-sm">
              <thead class="border-b border-ink/10 bg-ink/2 text-ink/65">
                <tr>
                  <th
                    v-for="label in [
                      'AI operation',
                      'Status',
                      'Credits',
                      'Date',
                    ]"
                    :key="label"
                    scope="col"
                    class="px-4 py-3 font-medium"
                  >
                    {{ label }}
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-ink/10">
                <tr v-for="row in data" :key="row.id">
                  <th scope="row" class="px-4 py-4 font-semibold">
                    {{ labels[row.tool] ?? row.tool }}
                  </th>
                  <td class="px-4 py-4">{{ row.status }}</td>
                  <td class="px-4 py-4 tabular-nums">
                    {{
                      row.credits === null
                        ? "—"
                        : (row.estimated ? "≈ " : "") +
                          number.format(row.credits)
                    }}<span
                      v-if="row.credits !== null && row.estimated"
                      class="text-ink/65"
                    >
                      estimated</span
                    >
                  </td>
                  <td class="px-4 py-4">{{ dateLabel(row.createdAt) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </GFrame>
      </template>
      <template #empty>
        <GEmptyState
          title="No AI usage in the last 30 days"
          description="Drafts and playbook tests will appear here after they run."
        >
          <UButton variant="outline" to="/outbound/playbooks"
            >
Open Playbooks
</UButton
          >
        </GEmptyState>
      </template>
    </Query>
  </div>
</template>
