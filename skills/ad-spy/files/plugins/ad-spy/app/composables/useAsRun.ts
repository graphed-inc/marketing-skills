import { inject, provide, reactive, shallowRef, type InjectionKey } from "vue";
import { useGraphed, useNuxtApp } from "#imports";
import type { AsJson } from "./useAsQuery";
import { z } from "zod";

const progress = z.object({ message: z.string() });

const runKey: InjectionKey<ReturnType<typeof provideAsRun>> =
  Symbol("Ad spy run");

export function provideAsRun() {
  const client = useGraphed();
  const queries = useNuxtApp().$graphedQueries;
  const state = reactive({
    busy: false,
    message: "",
    error: "",
    cancelling: false,
  });
  const handle = shallowRef<Awaited<ReturnType<typeof client.start>>>();

  async function start(
    action: string,
    input: AsJson,
    invalidates: string[] = [],
    idempotencyKey?: string,
  ) {
    if (state.busy) throw new Error("A run is already in progress.");
    Object.assign(state, {
      busy: true,
      message: "Starting run…",
      error: "",
    });
    const events = new AbortController();
    try {
      const current = await client.start(`ad-spy/actions/${action}`, input, {
        signal: events.signal,
        idempotencyKey,
      });
      handle.value = current;
      state.message = "Run in progress…";
      void (async () => {
        for await (const event of current.events()) {
          if (events.signal.aborted) break;
          if (event.type === "progress") {
            const update = progress.safeParse(event.data);
            if (update.success) state.message = update.data.message;
          }
          if (event.type === "tool")
            state.message = `${event.data.tool} · ${event.data.status}`;
        }
      })().catch(() => {
        // The Call still settles through polling when its event stream is unavailable.
      });
      const result = await current.result();
      state.message = "Run complete";
      await Promise.all(
        [...new Set([...invalidates, "usage", "recent-runs"])].map((name) =>
          queries.invalidateQueries([`ad-spy/queries/${name}`]),
        ),
      );
      return result;
    } catch (error) {
      state.message = "";
      state.error = error instanceof Error ? error.message : "The run failed.";
      throw error;
    } finally {
      events.abort();
      handle.value = undefined;
      state.busy = false;
      state.cancelling = false;
    }
  }

  async function run(
    action: string,
    input: AsJson,
    invalidates: string[] = [],
  ) {
    try {
      await start(action, input, invalidates);
      return true;
    } catch {
      return false;
    }
  }

  async function cancel() {
    if (!handle.value || state.cancelling) return;
    state.cancelling = true;
    try {
      await handle.value.cancel();
      if (state.busy) state.message = "Cancellation requested…";
    } catch (error) {
      state.error =
        error instanceof Error ? error.message : "Cancellation failed.";
      state.cancelling = false;
    }
  }

  const controller = { state, handle, run, start, cancel };
  provide(runKey, controller);
  return controller;
}

export function useAsRun() {
  const run = inject(runKey);
  if (!run) throw new Error("Ad spy Run controls require AsWorkspace.");
  return run;
}
