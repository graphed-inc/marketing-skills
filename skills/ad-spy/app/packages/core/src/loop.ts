// Background loops that stay quiet when there is nothing to do. A loop runs when wake() says new
// work was saved, and every IDLE_MS as a safety net for work this process did not see: rows queued
// by the CLI or the cron job, and rows a restart left half done.
export const IDLE_MS = 5 * 60_000;
const RETRY_MS = 60_000;

// Next bundles the API routes and the boot file separately, so each can hold its own copy of this
// module. The loops live on globalThis so wake() in one copy reaches loops started in the other.
type LoopGlobal = typeof globalThis & { __adSpyLoops?: Set<() => void> };
const loops = (): Set<() => void> => ((globalThis as LoopGlobal).__adSpyLoops ??= new Set());

// Call after saving work for a loop. Does nothing in a process with no loops (the CLI).
export function wake(): void {
  for (const poke of loops()) poke();
}

type LoopOptions = {
  gapMs: number; // the shortest time between two runs, however often wake() is called
  idleMs?: number;
  delayMs?: number; // before the first run
  onError: (error: Error) => void;
};

// `work` returns true when more work is likely soon: it then runs again after gapMs, not idleMs.
// Returns a function that stops the loop.
export function startLoop(work: () => Promise<boolean>, { gapMs, idleMs = IDLE_MS, delayMs = 0, onError }: LoopOptions): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let stopped = false;
  let last = -Infinity;

  const schedule = (ms: number): void => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(run, ms);
    timer.unref?.();
  };
  const soon = (): void => schedule(Math.max(0, last + gapMs - Date.now()));

  async function run(): Promise<void> {
    running = true;
    again = false;
    last = Date.now();
    let next = idleMs;
    try {
      if (await work()) next = gapMs;
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
      next = Math.max(gapMs, RETRY_MS);
    }
    running = false;
    // Work saved during this run may have been missed by it.
    if (again) soon();
    else schedule(next);
  }

  const poke = (): void => {
    if (running) again = true;
    else soon();
  };
  loops().add(poke);
  schedule(delayMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
    loops().delete(poke);
  };
}
