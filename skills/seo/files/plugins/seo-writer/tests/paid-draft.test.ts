import { AsyncLocalStorage } from "node:async_hooks";
import type { AppSql, AppTools, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { draftContext, storedDraftSchema } from "../draft.js";
import { settings } from "../inputs.js";
import { runDraft } from "../workflows/writer.js";
import { briefResponse, modelReply } from "./fixtures.js";

it.each(["repeats", "fails", "oversized"])(
  "saves merged sections and reuses earlier replies after a later group fails (repair %s)",
  async (repairOutcome) => {
    const fence = (value: object) =>
      "\x60\x60\x60json\n" + JSON.stringify(value) + "\n\x60\x60\x60";
    const opening = "Four things decide whether a shade plant settles in.";
    const body =
      "Light comes first: place the pot near a window that gets no direct sun. Water only when the top layer feels dry. Choose a soil with bark in it so the roots get air. Feed at half strength in spring and stop in autumn.";
    const section = (...copy: string[]) => fence({ sections: [copy] });
    const early = section(
      "Shade plants cope with low, indirect daylight, which makes them a good match for a hallway or a north-facing room. " +
        "Their broad leaves catch what little light there is, so a dusty leaf costs them more than it would cost a cactus. ".repeat(6),
    );
    // One merged body instead of an opening and four H3 bodies.
    const merged = section(opening, body);
    const repair = section(opening, body.slice(0, body.indexOf(" Feed")));
    const missing = ["Light", "Water", "Soil", "Feeding"];
    const configured = settings.parse({});
    const item = {
      id: "shade",
      keyword: "shade plants",
      status: "briefed",
    };
    const project = {
      id: "default",
      name: "Fernhouse",
      about: "Houseplants for rooms with little sun",
      domain: "example.test",
      location: 2840,
      language: "en",
      gscSite: null,
    };
    const brief = {
      ...briefResponse,
      outline: [
        { h2: "Why Shade Matters", h3: [] },
        { h2: "What a Shade Plant Needs", h3: missing },
        { h2: "Winter Care", h3: [] },
      ],
      questions: ["Where should it stand?"],
      links: { outbound: [], inbound: [] },
    };
    const cache = new Map<string, string>();
    const reservations: string[] = [];
    const stored: string[] = [];
    const settlements: SqlParam[][] = [];
    const sql: AppSql = async <Row extends SqlRow>(
      statement: TemplateStringsArray,
      ...values: SqlParam[]
    ) => {
      const query = statement.join("?");
      let rows: SqlRow[] = [];
      if (query.includes('FROM "seo-research".projects')) {
        rows = [project];
      } else if (query.includes("SELECT id, keyword, status")) {
        rows = [item];
      } else if (query.includes('FROM "seo-writer".briefs')) {
        rows = [
          { id: "brief", itemId: item.id, result: JSON.stringify(brief) },
        ];
      } else if (query.includes('FROM "seo-writer".pages')) {
        expect(values).toEqual([project.id]);
        rows = [
          {
            url: "https://example.test/shade-plants",
            title: "Shade plants",
            clicks: 21,
            sitemap: true,
            gsc: false,
          },
        ];
      } else if (query.includes("SELECT result::text AS output")) {
        const output = cache.get(String(values[1]));
        if (output !== undefined) rows = [{ output }];
      } else if (query.includes('DELETE FROM "seo-writer".tool_cache')) {
        cache.delete(String(values[1]));
      } else if (query.includes('INSERT INTO "seo-writer".tool_calls')) {
        reservations.push(String(values[0]));
      } else if (query.includes('INSERT INTO "seo-writer".tool_cache')) {
        cache.set(String(values[1]), String(values[2]));
      } else if (query.includes('INSERT INTO "seo-writer".drafts')) {
        stored.push(String(values[4]));
      } else if (query.includes("SELECT status")) {
        rows = [{ status: "running" }];
      } else if (query.includes('UPDATE "seo-writer".tool_calls')) {
        settlements.push(values);
        rows = [{ id: "updated" }];
      } else if (query.includes("RETURNING id")) {
        rows = [{ id: "updated" }];
      }
      return rows as Row[];
    };
    const intro = {
      title: "Shade plants",
      slug: "shade-plants",
      metaDescription: "Pick a plant for a dark room.",
      excerpt: "Start with the light.",
      markdown: "Stand in the room at noon and look for shadows.",
    };
    const ending = {
      markdown: "Let the room choose the plant.",
      faq: [
        {
          question: "Where should it stand?",
          answer: "Two steps back from the window.",
        },
      ],
    };
    const recovery =
      "Move the pot off the cold sill and water less. ".repeat(24);
    const llm = vi.fn<AppTools["llm"]>();
    let recoveryCalls = 0;
    llm.mockImplementation(async (request) => {
      const context = draftContext(request);
      if (request.schema)
        return {
          ...modelReply(
            request,
            context.includes("earlierHeadings") ? ending : intro,
          ),
          run: "trn_fixture",
          billedMicros: 100,
        };
      let reply = "";
      if (context.includes('"h2":"Why Shade Matters"')) {
        expect(context).toContain(project.about);
        expect(context).toContain(
          "https://example.test/shade-plants",
        );
        reply = early;
      }
      if (context.includes('"h2":"What a Shade Plant Needs"')) {
        const isRepair = request.idempotencyKey?.endsWith(":repair");
        if (isRepair && repairOutcome === "fails")
          throw new Error("Model unavailable");
        if (isRepair && repairOutcome === "oversized")
          throw Object.assign(new Error("Tool result is too large"), {
            name: "ToolResultTooLargeError",
            run: "trn_large",
            billedMicros: 1_234_567,
          });
        reply = isRepair ? repair : merged;
      }
      if (context.includes('"h2":"Winter Care"'))
        reply =
          repairOutcome !== "oversized" && ++recoveryCalls <= 2
            ? ""
            : fence({ sections: [[recovery]] });
      return {
        text: reply,
        model: "fixture",
        run: "trn_fixture",
        billedMicros: 100,
      };
    });
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing workflow step storage");
    const contextKey = Symbol.for("graphed.workflow.context");
    const previousContext = Reflect.get(globalThis, contextKey);
    const progressKey = Symbol.for("graphed.workflow.progress");
    const previousProgress = Reflect.get(globalThis, progressKey);
    const draft = (runId: string) =>
      storage.run({ workflowMetadata: { workflowRunId: runId } }, () =>
        runDraft({ itemId: item.id }),
      );
    try {
      Reflect.set(
        globalThis,
        contextKey,
        (
          callback: (ctx: {
            sql: AppSql;
            settings: typeof configured;
            tools: { llm: typeof llm };
          }) => Promise<object>,
        ) => callback({ sql, settings: configured, tools: { llm } }),
      );
      Reflect.set(globalThis, progressKey, async () => {});
      if (repairOutcome === "oversized") {
        const result = await draft("oversized");
        expect(result.warnings).toContain(
          "The llm:writer-draft-sections result was too large to deliver (run trn_large, billed 123.46 credits). Request fewer rows and retry.",
        );
        expect(settlements.map((values) => values.slice(0, 4))).toContainEqual([
          "failed",
          1_234_567,
          "trn_large",
          false,
        ]);
        const replayed = await draft("replay");
        expect(replayed.warnings).not.toContainEqual(
          expect.stringContaining("trn_large"),
        );
        return;
      }
      await expect(draft("first")).rejects.toThrow(
        /sections response: No usable text/,
      );
      expect(stored).toHaveLength(0);
      expect(llm).toHaveBeenCalledTimes(6);
      expect(
        llm.mock.calls.filter(([request]) =>
          draftContext(request).includes(
            '"h2":"What a Shade Plant Needs"',
          ),
        ),
      ).toHaveLength(2);
      const initialReservations = reservations.length;
      const result = await draft("retry");
      expect(
        llm.mock.calls.slice(6).map(([request]) => draftContext(request)),
      ).toEqual([
        expect.stringContaining('"h2":"Winter Care"'),
        expect.stringContaining("earlierHeadings"),
      ]);
      expect(reservations).toHaveLength(initialReservations + 2);
      const saved = storedDraftSchema.parse(JSON.parse(stored[0] ?? ""));
      expect(result.warnings).toEqual(saved.warnings);
      for (const copy of [opening, body])
        expect(saved.markdown).toContain(copy);
      expect(saved.markdown).toContain(
        "[Shade plants](https://example.test/shade-plants) cope with low, indirect daylight",
      );
      expect(saved.placedLinks).toMatchObject([
        {
          url: "https://example.test/shade-plants",
          section: "Why Shade Matters",
        },
      ]);
      expect(saved.markdown).toContain("Stand in the room at noon and look for shadows.");
      expect(saved.markdown).toContain("Two steps back from the window.");
      for (const heading of missing) {
        expect(saved.markdown).not.toContain("### " + heading);
        expect(saved.warnings).toContainEqual(
          expect.stringMatching(new RegExp(heading + ".*missing", "i")),
        );
      }
    } finally {
      Reflect.set(globalThis, contextKey, previousContext);
      Reflect.set(globalThis, progressKey, previousProgress);
    }
  },
);
