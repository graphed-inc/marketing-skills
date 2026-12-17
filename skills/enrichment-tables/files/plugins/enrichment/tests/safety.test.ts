import { expectStructuralSchema } from "./structural-schema.js";
import { aiOutputSchema } from "../model-contract.js";
import { expect, it, vi } from "vitest";
import {
  executeRows,
  paid,
  type BudgetStore,
  type RunStore,
  type RunTools,
} from "../execution.js";
import { identifyCell } from "../plan.js";
import { authorize, issueQuote } from "../quote.js";
import type { Cell, Column, Json, Row } from "../model-shared.js";
import { company, domain, email, firstLine } from "./examples.js";

function fixture(llm?: Parameters<typeof executeRows>[4]["llm"]) {
  const calls: string[] = [];
  const recorded = new Map<string, Cell>();
  const attempts: Parameters<RunStore["settle"]>[0][] = [];
  const rows: Row[] = [1, 2, 3].map((position) => ({
    id: String(position),
    sheetId: "sheet",
    position,
    input: { Website: `https://acme${position}.test` },
  }));
  let spent = 0;
  const tools = {
    call: async (tool) => {
      calls.push(tool);
      const outputs: Record<string, Json> = {
        "apollo:organizations.enrich": {
          organization: { name: "Acme", industry: "Software" },
        },
        "getleads:enrich.from-person": { results: [] },
        "leadmagic:people.email-finder": { email: "pat@acme.test" },
        "million-verifier:validate": { result: "ok" },
      };
      return {
        output: outputs[tool] ?? null,
        run: `tool-${calls.length}`,
        billedMicros: 9_200,
      };
    },
    llm:
      llm ??
      (async () => {
        calls.push("llm");
        return {
          text: "I saw your launch.",
          model: "openai/gpt-4o-mini",
          run: "llm-1",
          billedMicros: 500,
        };
      }),
    publicFetch: async () => {
      calls.push("fetch.public");
      return {
        body: '{"hello":"world"}',
        status: 200,
        headers: {},
        bytes: 17,
        truncated: false,
      };
    },
  } satisfies RunTools;
  const store: RunStore = {
    identify: async (row, column, entries, planKey) =>
      identifyCell(row, column, entries, planKey),
    read: async (row, column) => recorded.get(`${row}:${column}`),
    write: async (cell) => {
      recorded.set(`${cell.rowId}:${cell.columnId}`, cell);
    },
    reserve: async (request, limit) => {
      const existing = attempts.find((item) => item.key === request.key);
      if (existing) return { state: "settled", result: existing };
      return spent + request.micros <= limit
        ? { state: "reserved" }
        : { state: "budget" };
    },
    settle: async (result) => {
      attempts.push(result);
      spent += result.billedMicros ?? 0;
    },
  };
  async function run(
    columns: Column[],
    {
      mode = "all",
      key = "run",
      limit = 100,
      confirmed = true,
      source = rows,
    }: {
      mode?: "all" | "empty" | "auto";
      key?: string;
      limit?: number;
      confirmed?: boolean;
      source?: Row[];
    } = {},
  ) {
    const plan = {
      columns: [
        ...new Map(
          [domain, company, email, firstLine, ...columns].map((column) => [
            column.id,
            column,
          ]),
        ).values(),
      ].sort((a, b) => a.position - b.position),
      targets: columns.map(({ id }) => id),
      rows: source,
      mode,
      key,
    };
    const request = { scope: key, credits: 100, requiresConfirmation: true };
    const token = issueQuote("secret", request, 0);
    return executeRows(
      plan,
      mode === "auto"
        ? { mode: "automatic" }
        : authorize("secret", request, token, confirmed, 1),
      limit,
      store,
      tools,
    );
  }
  return { tools, calls, store, rows, attempts, recorded, run };
}

it("makes no paid tool or LLM call without confirmation", async () => {
  const fake = fixture();
  await expect(
    fake.run([company, firstLine], { confirmed: false }),
  ).rejects.toThrow(/confirm/i);
  expect(fake.calls).toEqual([]);
  const request = { scope: "sheet:1", credits: 1, requiresConfirmation: true };
  const quote = issueQuote("secret", request, 0);
  expect(() =>
    authorize("secret", { ...request, scope: "sheet:2" }, quote, true, 1),
  ).toThrow(/estimate/i);
});

it("never re-bills filled cells on empty-only runs or resume", async () => {
  const fake = fixture();
  await fake.run([company]);
  await fake.run([company]);
  await fake.run([company], { mode: "empty", key: "second" });
  expect(fake.calls).toHaveLength(3);
  await fake.run([company], { key: "explicit-rerun" });
  expect(fake.calls).toHaveLength(6);
});

it("bills a retried step once after its provider response was persisted", async () => {
  const fake = fixture();
  const write = fake.store.write;
  fake.store.write = async (cell) => {
    if (cell.status === "done" && cell.columnId === company.id) {
      fake.store.write = write;
      throw new Error("write interrupted");
    }
    await write(cell);
  };
  await expect(fake.run([company])).rejects.toThrow("write interrupted");
  await fake.run([company]);
  expect(fake.calls).toHaveLength(3);
  expect(fake.attempts).toHaveLength(3);
});

it("stops mid-run at the daily limit and marks the remaining cells skipped-limit", async () => {
  const fake = fixture();
  await fake.run([company], { limit: 1.5 });
  expect(fake.calls).toHaveLength(1);
  expect(fake.recorded.get("1:company")?.status).toBe("done");
  expect(fake.recorded.get("2:company")?.status).toBe("skipped-limit");
  expect(fake.recorded.get("3:company")?.status).toBe("skipped-limit");
});

it("adds rows without making paid calls while auto-update is off", async () => {
  const fake = fixture();
  await fake.run([company, firstLine], { mode: "auto" });
  expect(fake.calls).toEqual([]);
});

it("auto-updates only changed and new row inputs", async () => {
  const fake = fixture();
  const enabled = { ...company, autoUpdate: true };
  await fake.run([enabled], { mode: "auto", source: fake.rows.slice(0, 2) });
  await fake.run([enabled], { mode: "auto", key: "added", source: fake.rows });
  await fake.run([enabled], {
    mode: "auto",
    key: "edited",
    source: [
      fake.rows[0],
      { ...fake.rows[1], input: { Website: "beta.test" } },
      fake.rows[2],
    ],
  });
  expect(fake.calls).toHaveLength(4);
});

it("tries waterfall providers in order and stops on a verified result", async () => {
  const fake = fixture();
  await fake.run([email], { source: fake.rows.slice(0, 1) });
  expect(fake.calls).toEqual([
    "getleads:enrich.from-person",
    "leadmagic:people.email-finder",
    "million-verifier:validate",
  ]);
  expect(fake.recorded.get("1:email")?.result).toMatchObject({
    source: "leadmagic_email",
    value: "pat@acme.test",
    verify: "ok",
  });
});

it("uses only public GET for HTTP cells and keeps their full JSON", async () => {
  const fake = fixture();
  const http: Column = {
    ...company,
    id: "http",
    name: "HTTP",
    kind: "http",
    position: 5,
    config: { url: "https://{{Domain}}", pick: "hello" },
  };
  await fake.run([http], { source: fake.rows.slice(0, 1) });
  expect(fake.calls).toEqual(["fetch.public"]);
  expect(fake.recorded.get("1:http")).toMatchObject({
    value: "world",
    result: { hello: "world" },
    billedMicros: 0,
  });
});

it.each([
  { score: 5, name: "keeps a null-free structured cell reply" },
  { score: null, name: "accepts a required nullable cell and decodes it as blank" },
  { missingJson: true, name: "fails a text-only AI cell without repairing it" },
])("$name", async ({ missingJson, score = 5 }) => {
  const values = { summary: "Water early", score };
  const llm = vi
    .fn<Parameters<typeof executeRows>[4]["llm"]>()
    .mockResolvedValue({
      text: missingJson ? JSON.stringify(values) : "garbage",
      ...(missingJson ? {} : { json: values }),
      model: "fixture",
      run: "first",
      billedMicros: 4,
    });
  const { run, rows, recorded } = fixture(llm);
  await run(
    [
      {
        ...firstLine,
        config: {
          prompt: "Summarize the watering plan.",
          fields: ["summary", "score"],
        },
      },
    ],
    { source: rows.slice(0, 1) },
  );
  expectStructuralSchema(llm.mock.calls[0]?.[0]?.schema);
  expect(llm).toHaveBeenCalledTimes(1);
  expect(recorded.get("1:line")).toMatchObject(
    missingJson
      ? { status: "error", error: "This Graphed platform does not support reply schemas yet, so structured AI enrichment cannot run. Ask for the platform update, then retry." }
      : { status: "done", result: { ...values, score: score ?? "" } },
  );
});

it("keeps the requested fields of a structured AI cell with extra or missing keys, without a repair", async () => {
  const llm = vi
    .fn<Parameters<typeof executeRows>[4]["llm"]>()
    .mockResolvedValueOnce({
      text: "garbage",
      json: { summary: "Water early", notes: "extra" },
      model: "fixture",
      run: "first",
      billedMicros: 4,
    });
  const { run, rows, recorded } = fixture(llm);
  const column = {
    ...firstLine,
    config: {
      prompt: "Summarize the watering plan.",
      fields: ["summary", "score"],
    },
  };
  await run([column], { source: rows.slice(0, 1) });
  expect(llm).toHaveBeenCalledTimes(1);
  expect(recorded.get("1:line")).toMatchObject({
    status: "done",
    result: { summary: "Water early", score: "" },
  });
});

it("records a ready call at its estimate while billing is pending", async () => {
  const settle = vi.fn<BudgetStore["settle"]>();
  const request = {
    key: "attempt",
    runId: "run",
    tool: "serper:search",
    micros: 1150,
  };
  await paid(
    { reserve: async () => ({ state: "reserved" }), settle },
    request,
    10_000,
    async () => ({ output: {}, run: "trn_fixture", billedMicros: null }),
  );
  expect(settle).toHaveBeenCalledWith(
    expect.objectContaining({
      toolRunId: "trn_fixture",
      billedMicros: 1150,
      estimated: true,
    }),
  );
});

it("settles a charged rejection without a cached result", async () => {
  const reserve = vi
    .fn<BudgetStore["reserve"]>()
    .mockResolvedValue({ state: "reserved" });
  const settle = vi.fn<BudgetStore["settle"]>();
  const request = {
    key: "attempt",
    runId: "run",
    tool: "serper:search",
    micros: 1150,
  };
  await paid({ reserve, settle }, request, 10_000, async () => {
    expect(reserve).toHaveBeenCalledWith(request, 10_000);
    throw {
      name: "ToolResultTooLargeError",
      run: "trn_fixture",
      billedMicros: 1_234,
    };
  });
  expect(settle).toHaveBeenCalledWith({
    key: "attempt",
    toolRunId: "trn_fixture",
    billedMicros: 1234,
    estimated: false,
    error: expect.stringContaining("trn_fixture, billed 0.1234 credits"),
    result: null,
  });
});

it("keeps the request schema valid for the longest escaped field names", async () => {
  const fields = [
    "__proto__",
    ...Array.from(
      { length: 19 },
      (_, i) => String(i).padStart(2, "0") + "\u0000".repeat(98),
    ),
  ];
  expectStructuralSchema(aiOutputSchema(fields));
  const llm = vi
    .fn<Parameters<typeof executeRows>[4]["llm"]>()
    .mockResolvedValue({
      text: "garbage",
      json: { field_2: { json: '{"answer":[1,true]}' } },
      model: "fixture",
      run: "first",
      billedMicros: 1,
    });
  const { run, rows, recorded } = fixture(llm);
  await run(
    [{ ...firstLine, config: { prompt: "Extract the information.", fields } }],
    {
      source: rows.slice(0, 1),
    },
  );
  const request = llm.mock.calls[0]?.[0];
  expectStructuralSchema(request?.schema);
  expect(request?.messages[0]?.content).toContain(JSON.stringify(fields[1]));
  expect(recorded.get("1:line")).toMatchObject({
    status: "done",
    result: { [fields[1] ?? ""]: { answer: [1, true] } },
  });
});

it("shows oversized provider results as cell errors even when the charge contains 404", async () => {
  const { tools, rows, run, recorded, attempts } = fixture();
  vi.spyOn(tools, "call").mockRejectedValueOnce({
    name: "ToolResultTooLargeError",
    run: "trn_company",
    billedMicros: 404_000,
  });
  await run([company], { source: rows.slice(0, 1) });
  expect(recorded.get("1:company")).toMatchObject({
    status: "error",
    error: expect.stringContaining("trn_company, billed 40.4 credits"),
    billedMicros: 404_000,
  });
  expect(attempts[0]).toMatchObject({
    toolRunId: "trn_company",
    billedMicros: 404_000,
    estimated: false,
  });
});
