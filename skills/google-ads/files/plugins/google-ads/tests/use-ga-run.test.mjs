import { afterEach, expect, it, vi } from "vitest";
import { createClient } from "@graphed/cloud-sdk";
import { useGaRun } from "../app/composables/useGaRun.js";

vi.mock("#imports", () => ({ useGraphed: createClient }));

afterEach(() => vi.unstubAllGlobals());

const settled = (message) =>
  Response.json({ response_status: 400, response: { error: message } });
const pending = () =>
  Response.json(
    { id: "cld_call_fixture" },
    {
      status: 202,
      headers: { Location: "/__graphed/calls/cld_call_fixture" },
    },
  );
const cases = [
  {
    name: "settled failure",
    failure: () => settled("Review failed"),
    reuse: false,
  },
  {
    name: "bare RPC failure",
    failure: () => settled("App RPC failed"),
    reuse: false,
  },
  {
    name: "fetch failure",
    failure: () => {
      throw new TypeError("Connection lost");
    },
    reuse: true,
  },
  {
    name: "abort",
    failure: () => {
      throw new DOMException("Aborted", "AbortError");
    },
    reuse: true,
  },
  {
    name: "timeout",
    failure: () => {
      throw new DOMException("Timed out", "TimeoutError");
    },
    reuse: true,
  },
  {
    name: "HTTP failure",
    failure: () => new Response(null, { status: 502 }),
    reuse: true,
  },
  {
    name: "invalid JSON",
    failure: () => new Response("not JSON"),
    reuse: true,
  },
  {
    name: "invalid pending JSON",
    failure: () => new Response("not JSON", { status: 202 }),
    reuse: true,
  },
  {
    name: "start RPC failure",
    failure: () => Response.json({ response_status: 500, response: null }),
    reuse: false,
    duringStart: true,
  },
  {
    name: "start transport failure",
    failure: () => new Response(null, { status: 503 }),
    reuse: true,
    duringStart: true,
  },
];

it.each(cases)(
  "retries after $name",
  async ({ failure, reuse, duringStart }) => {
    const saved = new Map();
    const keys = [];
    vi.stubGlobal("sessionStorage", {
      getItem: (key) => saved.get(key),
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    });
    vi.stubGlobal("fetch", async (_url, init) => {
      if (init.method === "POST") {
        keys.push(new Headers(init.headers).get("Idempotency-Key"));
        if (duringStart && keys.length === 1) return failure();
        return pending();
      }
      if (keys.length === 1) return failure();
      return Response.json({
        response_status: 200,
        response: { result: "done" },
      });
    });

    const first = useGaRun("review");
    expect(await first.run({ ai: false })).toBeUndefined();
    expect(first.error.value).toBeTruthy();

    const retry = duringStart ? first : useGaRun("review");
    expect(await retry.run({ ai: false })).toBe("done");
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[0] === keys[1]).toBe(reuse);
    expect(saved.size).toBe(0);
  },
);
