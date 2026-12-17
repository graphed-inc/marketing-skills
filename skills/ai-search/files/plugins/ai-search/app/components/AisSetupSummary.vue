<script setup lang="ts">
import { useAisQuery, type AisResult } from "../composables/useAisQuery";

const props = defineProps<{ runId: string }>();
const input = () => ({ runId: props.runId });
const status = useAisQuery("run-status", input);
const overview = useAisQuery("overview", input);
const citations = useAisQuery("citations", () => ({ ...input(), limit: 5 }));
const facts = useAisQuery("facts", () => ({ ...input(), limit: 4 }));
const engineBars = (data: AisResult<"overview">) =>
  data.engines.flatMap(({ name, brands }) => {
    const own = brands.find(({ key }) => key === "me");
    return own?.answers ? [{ name, value: own.visibility, accent: true }] : [];
  });
</script>

<template>
  <div class="space-y-4">
    <Query :query="status">
      <template #empty>
        <p class="text-sm text-muted">
          This check’s status is unavailable. Open Overview to see your current
          visibility.
        </p>
      </template>
      <template #loading
        >
<SkeletonText :lines="1" label="Loading check status"
      />
</template>
      <template #default="{ data }">
        <p class="text-sm text-muted">
          {{ data.answered }} answers returned from
          {{ data.attempted }} attempts.
          <template v-if="data.summary?.budgetStopped">
            The check stopped at the daily credit limit.
          </template>
        </p>
      </template>
    </Query>
    <Query :query="overview">
      <template #loading
        >
<AisBars title="Visibility by engine" :skeleton-rows="4"
      />
</template>
      <template #default="{ data }">
        <AisBars
          v-if="data.answers"
          title="Visibility by engine"
          :rows="engineBars(data)"
          empty="No successful unbranded answers in this check."
        />
        <GFrame v-else>
          <GEmptyState
            title="No successful answers in this check"
            description="Review your prompts before running another check."
          />
        </GFrame>
      </template>
    </Query>
    <div class="grid gap-4 md:grid-cols-2">
      <GFrame inner-class="space-y-3 p-4">
        <h3 class="font-semibold">Prompts rivals win</h3>
        <Query :query="overview">
          <template #loading
            >
<SkeletonText :lines="3" label="Loading rival wins"
          />
</template>
          <template #default="{ data }">
            <ul v-if="data.rivalWins.length" class="space-y-2 text-sm">
              <li v-for="row in data.rivalWins.slice(0, 3)" :key="row.promptId">
                <NuxtLink
                  :to="{
                    path: '/ai-search/prompts',
                    query: {
                      prompt: row.promptId,
                      run: runId,
                      text: row.promptText,
                    },
                  }"
                  class="text-ember-ink underline underline-offset-2"
                >
                  {{ row.promptText }}
                </NuxtLink>
                <span class="ml-2 text-muted">({{ row.answers }} answers)</span>
              </li>
            </ul>
            <p v-else class="text-sm text-muted">
              No rival-only prompts found.
            </p>
          </template>
        </Query>
        <UButton to="/ai-search/prompts" variant="link" class="p-0">
          View prompts
        </UButton>
      </GFrame>
      <GFrame inner-class="space-y-3 p-4">
        <h3 class="font-semibold">Top cited sites</h3>
        <Query :query="citations">
          <template #loading
            >
<SkeletonText :lines="3" label="Loading cited sites"
          />
</template>
          <template #default="{ data }">
            <ul v-if="data.domains.length" class="space-y-2 text-sm">
              <li v-for="row in data.domains.slice(0, 3)" :key="row.domain">
                {{ row.domain }}
                <span class="text-muted">({{ row.answers }} answers)</span>
              </li>
            </ul>
            <p v-else class="text-sm text-muted">
              No sites cited in this check.
            </p>
          </template>
        </Query>
        <UButton to="/ai-search/citations" variant="link" class="p-0">
          View citations
        </UButton>
      </GFrame>
    </div>
    <GFrame inner-class="space-y-3 p-4">
      <h3 class="font-semibold">Wrong facts</h3>
      <Query :query="facts">
        <template #loading
          >
<SkeletonText :lines="4" label="Loading fact flags"
        />
</template>
        <template #empty
          >
<p class="text-sm text-muted">
            No wrong claims flagged in this check.
          </p>
</template
        >
        <template #default="{ data }">
          <ul class="space-y-2 text-sm">
            <li v-for="(row, index) in data" :key="index">{{ row.claim }}</li>
          </ul>
        </template>
      </Query>
      <UButton to="/ai-search/facts" variant="link" class="p-0">
        View facts
      </UButton>
    </GFrame>
  </div>
</template>
