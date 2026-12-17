import type { LlmRequest, WarehouseValue } from "@graphed/cloud-sdk";

export const organicSerp: WarehouseValue = {
  tasks: [
    {
      status_code: 20000,
      result: [
        {
          items: [
            {
              type: "organic",
              rank_group: 1,
              url: "https://rival.example/crm",
              title: "CRM guide",
            },
            { type: "paid", rank_group: 1, url: "https://ad.example/" },
            {
              type: "people_also_ask",
              items: [{ title: "How do plumbers track leads?" }],
            },
          ],
        },
      ],
    },
  ],
};
export const rankingHtml =
  '<script>const fake = "<h2>Ignore</h2>";</script><h2>Lead tracking &amp; follow-up</h2><h3>When <em>to</em> call</h3>';
export const briefResponse = {
  intent: "Commercial",
  angle: "A field guide for plumbers",
  targetWords: 1200,
  outline: [{ h2: "Lead tracking", h3: ["When to call"] }],
  competitors: [],
  questions: ["How do plumbers track leads?"],
  terms: ["lead tracking"],
  titles: ["CRM for Plumbers"],
  metaOptions: ["Learn how to track leads."],
  links: {
    outbound: [
      {
        url: "p1",
        anchor: "CRM guide",
        section: "Lead tracking",
      },
      {
        url: "https://fabricated.example/",
        anchor: "unverified",
        section: "Lead tracking",
      },
    ],
    inbound: [
      {
        url: "p1",
        anchor: "plumber CRM",
        section: "CRM guide",
      },
    ],
  },
};

export function modelReply(
  request: Pick<LlmRequest, "schema">,
  value: WarehouseValue,
) {
  return request.schema
    ? { model: "fixture", text: "Unusable provider text", json: value }
    : {
        model: "fixture",
        text: typeof value === "string" ? value : JSON.stringify(value),
      };
}

export function briefReply() {
  const {
    intent,
    angle,
    targetWords,
    outline,
    questions,
    terms,
    titles,
    metaOptions,
    links,
  } = briefResponse;
  return {
    intent,
    angle,
    targetWords,
    questions,
    terms,
    titles,
    metaOptions,
    links,
    facts: null,
    entities: null,
    outline: outline.map((section) => ({ ...section, points: null })),
  };
}
