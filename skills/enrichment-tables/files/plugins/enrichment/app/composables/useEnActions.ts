import { useGraphed } from "#imports";
import { ref } from "vue";
import { z } from "zod";
import type { JsonObject } from "../../model-shared";

const cost = z.object({
  credits: z.number(),
  aiCredits: z.number(),
  maxCredits: z.number(),
  label: z.string(),
});
export const enQuote = z.object({
  token: z.string(),
  requiresConfirmation: z.boolean(),
  perRow: cost,
  total: cost,
  count: z.number(),
});
export type EnQuote = z.output<typeof enQuote>;

export function useEnActions() {
  const client = useGraphed();
  const busy = ref(false);
  const error = ref("");

  async function perform<T>(task: () => Promise<T>) {
    if (busy.value) return;
    busy.value = true;
    error.value = "";
    try {
      return await task();
    } catch (cause) {
      error.value =
        cause instanceof Error ? cause.message : "The request failed.";
    } finally {
      busy.value = false;
    }
  }

  return {
    busy,
    error,
    perform,
    estimate: async (input: JsonObject) =>
      enQuote.parse(
        await client.call("enrichment/queries/run-estimate", input),
      ),
    async action(name: string, input: JsonObject, idempotencyKey?: string) {
      const path: `enrichment/actions/${string}` = `enrichment/actions/${name}`;
      if (!idempotencyKey) return client.call(path, input);
      const handle = await client.start(path, input, { idempotencyKey });
      return handle.result();
    },
    query: (name: string, input: JsonObject = {}) =>
      client.call(`enrichment/queries/${name}`, input),
  };
}
