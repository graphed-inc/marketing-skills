import type { Column } from "../model-shared.js";
import type { RowContext } from "../template-shared.js";

const base = { sheetId: "sheet", autoUpdate: false, presetId: null };

export const domain: Column = {
  ...base,
  id: "domain",
  position: 1,
  name: "Domain",
  kind: "formula",
  config: { expr: "domainOf({{Website}})" },
};
export const company: Column = {
  ...base,
  id: "company",
  position: 2,
  name: "Company",
  kind: "enrich",
  config: { preset: "apollo_company", inputs: { domain: "{{Domain}}" } },
};
export const email: Column = {
  ...base,
  id: "email",
  position: 3,
  name: "Email",
  kind: "waterfall",
  config: {
    verify: true,
    steps: [
      {
        preset: "getleads_email",
        inputs: {
          firstName: "Pat",
          lastName: "Lee",
          emailDomain: "{{Domain}}",
        },
      },
      {
        preset: "leadmagic_email",
        inputs: { firstName: "Pat", lastName: "Lee", domain: "{{Domain}}" },
      },
      { preset: "apollo_email", inputs: { domain: "{{Domain}}" } },
    ],
  },
};
export const firstLine: Column = {
  ...base,
  id: "line",
  position: 4,
  name: "First line",
  kind: "ai",
  config: { prompt: "Write a first line for {{Company}}." },
};
export function rowContext(domain: string, other = ""): RowContext {
  return new Map([
    ["Domain", { display: domain, value: domain }],
    ["Other", { display: other, value: other }],
  ]);
}
