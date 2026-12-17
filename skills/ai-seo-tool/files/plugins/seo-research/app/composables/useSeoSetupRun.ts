import { useGraphedSession } from "#imports";
import { onScopeDispose, ref } from "vue";
import type { z } from "zod";

type Json = z.output<ReturnType<typeof z.json>>;
type ObservedRun = {
  status: "waiting" | "running" | "completed" | "unavailable";
  result?: Json;
  error?: string | null;
};

const storageKey = "seo-research:setup-attempt";

/**
 * Setup is shared by the account, but a Call belongs to the member who made it.
 * That member's browser reconnects to the Call. Any other browser, or another
 * member in the same browser, follows the saved Run instead of calling again.
 */
export function useSeoSetupRun(
  read: (attempt: string, signal: AbortSignal) => Promise<ObservedRun>,
) {
  const session = useGraphedSession();
  const observing = ref(false);
  const observer = new AbortController();
  let started: string | undefined;
  onScopeDispose(() => observer.abort());

  function memberKey() {
    const { userId } = session.value;
    return userId ? `${storageKey}:${userId}` : undefined;
  }

  function remember(attempt: string) {
    started = attempt;
    const key = memberKey();
    if (!key) return;
    try {
      localStorage.setItem(key, attempt);
    } catch {
      // Without storage, this page still reconnects until it is reloaded.
    }
  }

  function startedHere(attempt: string) {
    if (started === attempt) return true;
    const key = memberKey();
    if (!key) return false;
    try {
      return localStorage.getItem(key) === attempt;
    } catch {
      return false;
    }
  }

  async function run(attempt: string, start: () => Promise<Json>) {
    if (startedHere(attempt)) return start();
    observing.value = true;
    const waitUntil = Date.now() + 15_000;
    try {
      while (!observer.signal.aborted) {
        const current = await read(attempt, observer.signal);
        if (current.status === "completed") return current.result;
        if (current.status === "unavailable")
          throw new Error(
            current.error ||
              "This setup run has ended. Reconnect to refresh setup or return to review.",
          );
        if (current.status === "waiting" && Date.now() >= waitUntil)
          throw new Error(
            "The setup run has not started. Return to review to try again.",
          );
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      observer.signal.throwIfAborted();
    } finally {
      observing.value = false;
    }
  }

  return { observing, remember, run };
}
