import { useGraphed } from "#imports";
import { ref } from "vue";
import { isOutcomeUnknown } from "../utils/runOutcome";
type Modes = { review: { ai: boolean }; keywords: { target: string } };
export function useGaRun<K extends keyof Modes>(mode: K) {
  const client = useGraphed();
  const busy = ref(false);
  const error = ref("");
  async function run(input: Modes[K]) {
    if (busy.value) return;
    const key = `google-ads:${mode}:${JSON.stringify(input)}`;
    const attempt = sessionStorage.getItem(key) ?? crypto.randomUUID();
    sessionStorage.setItem(key, attempt);
    const clearAttempt = () => {
      if (sessionStorage.getItem(key) === attempt)
        sessionStorage.removeItem(key);
    };
    busy.value = true;
    error.value = "";
    try {
      const action = mode === "review" ? "start-review" : "research-keywords";
      const handle = await client.start(
        `google-ads/actions/${action}`,
        { ...input, confirmed: true, attempt },
        { idempotencyKey: attempt },
      );
      const result = await handle.result();
      clearAttempt();
      return result;
    } catch (cause) {
      if (cause instanceof Error) {
        if (!isOutcomeUnknown(cause)) clearAttempt();
        error.value = cause.message;
      } else error.value = "Run failed.";
    } finally {
      busy.value = false;
    }
  }
  return { busy, error, run };
}
