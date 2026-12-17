import { useGraphed } from "#imports";
import { ref, shallowRef } from "vue";
import { z } from "zod";
import { isOutcomeUnknown } from "../utils/runOutcome.js";

type Json = z.output<ReturnType<typeof z.json>>;
type Action =
  | "start-draft"
  | "start-draft-batch"
  | "test-playbook"
  | "start-send"
  | "start-sync";
const quoteSchema = z.object({ label: z.string() });
const aiResult = z.object({
  text: z.string(),
  action: z.string(),
  attempt: z.string().optional(),
});

export function useObRun() {
  const client = useGraphed();
  const quote = ref("");
  const busy = ref(false);
  const error = ref("");
  const request = shallowRef<{ action: Action; input: Record<string, Json> }>();

  let quoteRevision = 0;

  async function perform<T>(task: () => Promise<T>) {
    if (busy.value) return;
    busy.value = true;
    error.value = "";
    try {
      return await task();
    } catch (cause) {
      error.value =
        cause instanceof Error
          ? cause.message
          : "Outbound could not finish the request.";
    } finally {
      busy.value = false;
    }
  }

  function estimate(
    action: Action,
    input: Record<string, Json>,
    fields: Record<string, Json>,
  ) {
    return perform(async () => {
      const revision = ++quoteRevision;
      quote.value = "";
      request.value = undefined;
      const result = quoteSchema.parse(
        await client.call("outbound/queries/draft-estimate", fields),
      );
      if (revision !== quoteRevision) return;
      quote.value = result.label;
      request.value = { action, input };
    });
  }

  async function start(action: Action, input: Record<string, Json>) {
    const bytes = new TextEncoder().encode(JSON.stringify(input));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const key = `outbound:${action}:${hash}`;
    const attempt = sessionStorage.getItem(key) ?? crypto.randomUUID();
    sessionStorage.setItem(key, attempt);
    try {
      const handle = await client.start(
        `outbound/actions/${action}`,
        action === "start-sync" ? input : { ...input, confirmed: true, attempt },
        { idempotencyKey: attempt },
      );
      const result = await handle.result();
      sessionStorage.removeItem(key);
      return { result, attempt };
    } catch (cause) {
      if (cause instanceof Error && !isOutcomeUnknown(cause))
        sessionStorage.removeItem(key);
      throw cause;
    }
  }

  function run() {
    const pending = request.value;
    if (!pending || !quote.value) return;
    return perform(async () => {
      const reply = await start(pending.action, pending.input);
      quote.value = "";
      request.value = undefined;
      return reply;
    });
  }

  function reset() {
    quoteRevision++;
    request.value = undefined;
    quote.value = "";
    error.value = "";
  }

  return {
    quote,
    busy,
    error,
    estimate,
    run,
    reset,
    perform,
    start: (action: Action, input: Record<string, Json>) =>
      perform(() => start(action, input)),
    parseAi: (value: Json, attempt: string) => {
      const result = aiResult.parse(value);
      if (result.action === "budget")
        throw new Error("The daily AI credit limit has been reached.");
      if (result.action === "failed" || result.action === "reserved")
        throw new Error(result.text || "The AI run is still being reconciled.");
      return { ...result, attempt: result.attempt ?? attempt };
    },
  };
}
