import { inject, provide, reactive, shallowRef, type InjectionKey } from "vue";
import { useGraphed, useNuxtApp } from "#imports";
import { z } from "zod";

type Json = z.output<ReturnType<typeof z.json>>;
const progress = z.object({
  message: z.string().optional(),
  checked: z.number().optional(),
  total: z.number().optional(),
});

const refreshResult = z.object({ refreshed: z.number(), failed: z.number() });

const runKey: InjectionKey<ReturnType<typeof provideSeoRun>> =
  Symbol("SEO run");

export function provideSeoRun() {
  const client = useGraphed();
  const queries = useNuxtApp().$graphedQueries;
  const state = reactive({
    busy: false,
    message: "",
    error: "",
    runId: "",
    cancelling: false,
  });
  const handle = shallowRef<Awaited<ReturnType<typeof client.start>>>();

  async function start(action: string, input: Json, invalidates: string[] = [], idempotencyKey?: string) {
    if (state.busy) throw new Error("A run is already in progress.");
    Object.assign(state, {
      busy: true,
      message: "Starting run…",
      error: "",
      runId: "",
    });
    const events = new AbortController();
    try {
      const current = await client.start(
        `seo-research/actions/${action}`,
        input,
        { signal: events.signal, idempotencyKey },
      );
      handle.value = current;
      state.runId = current.run ?? "";
      state.message = "Run in progress…";
      void (async () => {
        for await (const event of current.events()) {
          if (events.signal.aborted) break;
          state.runId = current.run ?? "";
          if (event.type === "progress") {
            const update = progress.safeParse(event.data);
            if (update.success) {
              const { message, checked, total } = update.data;
              state.message =
                [message, total === undefined ? "" : `${checked ?? 0}/${total}`]
                  .filter(Boolean)
                  .join(" · ") || state.message;
            }
          }
          if (event.type === "tool")
            state.message = `${event.data.tool} · ${event.data.status}`;
        }
      })().catch(() => {
        // The Call still settles through polling when its event stream is unavailable.
      });
      const result = await current.result();
      events.abort();
      const refresh =
        action === "refresh-list" ? refreshResult.safeParse(result) : null;
      state.message = refresh?.success
        ? `Refreshed ${refresh.data.refreshed} keywords.` +
          (refresh.data.failed
            ? ` ${refresh.data.failed} keywords couldn’t be refreshed. Refresh again to retry them.`
            : "")
        : "Run complete";
      await Promise.all(
        [...new Set([...invalidates, "usage", "recent-runs"])].map((name) =>
          queries.invalidateQueries([`seo-research/queries/${name}`]),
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

  async function run(action: string, input: Json, invalidates: string[] = []) {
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

export function useSeoRun() {
  const run = inject(runKey);
  if (!run) throw new Error("SEO Run controls require SeoWorkspace.");
  return run;
}
