import type { Column } from "./model-shared.js";

type Draft = Pick<Column, "name" | "kind" | "config">;
export function demoColumns(inputNames: string[]): Draft[] {
  const byName = (pattern: RegExp, fallback: string) =>
    inputNames.find((name) => pattern.test(name)) ?? fallback;
  const first = `{{${byName(/^first/i, "First name")}}}`;
  const last = `{{${byName(/^last/i, "Last name")}}}`;
  const domain = `{{${byName(/^domain$|website/i, "Domain")}}}`;
  return [
    {
      name: "Work email",
      kind: "waterfall",
      config: {
        steps: [
          {
            preset: "getleads_email",
            inputs: { firstName: first, lastName: last, emailDomain: domain },
          },
          {
            preset: "leadmagic_email",
            inputs: { firstName: first, lastName: last, domain },
          },
          {
            preset: "apollo_email",
            inputs: { firstName: first, lastName: last, domain },
          },
        ],
      },
    },
    {
      name: "Verify",
      kind: "enrich",
      config: { preset: "verify_email", inputs: { email: "{{Work email}}" } },
    },
    {
      name: "AI first line",
      kind: "ai",
      config: {
        prompt: `Write one short, specific opening line for ${first} at ${domain}. Use these facts if provided: {{Title}}, {{Company}}, {{Industry}}. Avoid compliments or unsupported claims.`,
      },
    },
  ];
}

export function numberCredits(value: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

export function guessPresetInputs(
  preset: { inputs: { key: string; match: string[]; default?: string }[] },
  names: string[],
) {
  return Object.fromEntries(
    preset.inputs.map((input) => {
      const name = input.match
        .map((pattern) =>
          names.find((name) => new RegExp(pattern, "i").test(name)),
        )
        .find((match) => match);
      return [input.key, name ? `{{${name}}}` : (input.default ?? "")];
    }),
  );
}
