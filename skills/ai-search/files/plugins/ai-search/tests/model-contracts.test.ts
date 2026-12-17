import { expect, it } from "vitest";
import { expectStructuralSchema } from "./structural-schema.js";
import { analyze } from "../analyze.js";
import { settings } from "../inputs.js";
import { defaultProject } from "../projects.js";
import {
  brandDraftRequest,
  writePromptsRequest,
} from "../workflows/setup-draft.js";
import {
  keywordPlanRequest,
  keywordSelectionRequest,
} from "../workflows/keyword-prompts.js";

const project = defaultProject(settings.parse({}));
it.each([
  brandDraftRequest("north.example", "en", "Website text"),
  writePromptsRequest(project, { count: 3, questions: [], previous: [] }),
  keywordPlanRequest(project, []),
  keywordSelectionRequest(project, 3, [{ keyword: "meal plan", volume: 100 }]),
])(
  "requests a structural setup schema within the delivery limit",
  (request) => {
    expectStructuralSchema(request.schema);
  },
);

it("uses the answer-reading validation schema for the analysis request", async () => {
  await analyze(
    project,
    "Question",
    "An answer with no claims",
    async (request) => {
      expectStructuralSchema(request.schema);
      expect(request.schema?.properties).toMatchObject({
        facts: { anyOf: [{ type: "array" }, { type: "null" }] },
      });
      return {
        text: "unusable model text",
        json: {
          sentiment: [],
          ordinary: [],
          others: [],
          facts: [],
          recommends: [],
        },
        model: "fixture",
      };
    },
  ).then((result) => expect(result.readOk).toBe(true));
});

it("uses validated answer-reading data when model text is unusable", async () => {
  const requests: string[] = [];
  const result = await analyze(
    project,
    "Question",
    "Try Example Soil",
    async ({ messages }) => {
      requests.push(JSON.stringify(messages));
      return {
        text: "unusable model text",
        json: {
          sentiment: [],
          ordinary: [],
          others: ["Example Soil"],
          facts: [],
          recommends: [],
        },
        model: "fixture",
      };
    },
  );
  expect(result).toMatchObject({ readOk: true, others: ["Example Soil"] });
  expect(requests).toHaveLength(1);
});

it("rejects a non-wrapper object with no answer-reading fields", async () => {
  const result = await analyze(
    project,
    "Question",
    "Try Example Soil",
    async () => ({
      text: '{"irrelevant":true}',
      model: "fixture",
    }),
  );
  expect(result.readOk).toBe(false);
});

it("accepts null for all defaulted reading fields", async () => {
  const result = await analyze(project, "Question", "No claims", async () => ({
    text: "unusable model text",
    json: {
      sentiment: null,
      ordinary: null,
      others: null,
      facts: null,
      recommends: null,
    },
    model: "fixture",
  }));
  expect(result).toMatchObject({ readOk: true, others: [], facts: [] });
  expect(result.warning).toBeUndefined();
});
