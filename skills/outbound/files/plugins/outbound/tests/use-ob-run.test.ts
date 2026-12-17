import { afterEach, expect, it, vi } from "vitest";
import { useObRun } from "../app/composables/useObRun.js";

vi.mock("#imports", async () => ({
  useGraphed: (await import("@graphed/cloud-sdk")).createClient,
}));

afterEach(() => vi.unstubAllGlobals());

it.each([
  { failure: "App RPC failed", reuse: false },
  { failure: "App RPC failed (HTTP 502)", reuse: true },
  { failure: "connection lost", reuse: true },
  { failure: "invalid JSON", reuse: true },
  { failure: "TimeoutError", reuse: true },
  { failure: "confirmation required", reuse: false },
])("retries after $failure across a reload", async ({ failure, reuse }) => {
  const keys: string[] = [];
  const saved = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => saved.get(key),
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "POST") {
      keys.push(new Headers(init.headers).get("Idempotency-Key") ?? "");
      if (keys.length === 1 && failure === "confirmation required")
        return Response.json({
          data: {
            code: "APP_ACTION_CONFIRMATION_REQUIRED",
            route: "outbound/actions/start-sync",
            message: failure,
          },
        }, { status: 409 });
      return new Response('{"id":"cld_call_example"}', {
        status: 202,
        headers: { Location: "/__graphed/calls/cld_call_example" },
      });
    }
    if (keys.length > 1)
      return Response.json({ response_status: 200, response: { result: "done" } });
    if (failure === "connection lost") throw new TypeError(failure);
    if (failure === "TimeoutError") throw new DOMException("Timed out", failure);
    if (failure === "invalid JSON") return new Response("not JSON");
    if (failure.endsWith("502)")) return new Response(null, { status: 502 });
    return Response.json({ response_status: 400, response: { error: failure } });
  });

  const first = useObRun();
  expect(await first.start("start-sync", {})).toBeUndefined();
  expect(first.error.value).toBeTruthy();

  const retry = useObRun();
  expect((await retry.start("start-sync", {}))?.result).toBe("done");
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[0] === keys[1]).toBe(reuse);
});
