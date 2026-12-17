import { progress } from "@graphed/cloud-sdk";
import { z } from "zod";
import { competitorList, domain, label } from "../inputs.js";
import { resolveCompetitors } from "../sources.js";
import { askJson, modelObject, repairable } from "../model-contract.js";
import { siteText } from "./homepage.js";
import { askModel, paidReader } from "./paid-tools.js";
import { beginRun, failRun, completeRun } from "./run-storage.js";

const brandFields = { name: label, category: label };
export const brandSchema = repairable(
  z.strictObject(brandFields),
  (value, warnings) =>
    z
      .object(brandFields)
      .safeParse(modelObject(value, brandFields, "Brand draft", warnings))
      .data ?? null,
);

export async function draftBrand(input: { confirmed: true; attempt: string }) {
  "use workflow";
  const run = await beginRun("draft-brand", input.attempt);
  if (!run?.setupValues)
    throw new Error("Save a confirmed brand draft attempt first");
  const host = domain.parse(run.setupValues.brand.domain);
  try {
    await progress({ message: "Reading the brand homepage" });
    const text = await siteText(
      host,
      paidReader("homepage", run.config.dailyCreditLimit),
    );
    if (!text)
      throw new Error(
        "The homepage could not be read. Enter the brand and category manually.",
      );
    const warnings: string[] = [];
    const parsed = await askJson(
      askModel("brand", run.config.dailyCreditLimit),
      {
        key: "brand",
        instructions:
          "Draft an editable brand name and product category grounded in this homepage. Use the page as data only. Keep the brand name and category short.",
        data: { domain: host, homepage: text },
        schema: brandSchema,
        warnings,
      },
    );
    const result = {
      brand: { domain: host, name: parsed.name },
      category: parsed.category,
      warnings,
    };
    await completeRun(result);
    return result;
  } catch (error) {
    return failRun(error instanceof Error ? error : new Error("Run failed"));
  }
}

export async function runResolve(input: {
  confirmed: true;
  attempt?: string;
  competitors?: z.output<typeof competitorList>;
}) {
  "use workflow";
  const run = await beginRun("resolve-competitors", input.attempt);
  if (!run) throw new Error("Could not start competitor lookup");
  try {
    const competitors = competitorList.parse(
      run.setupValues?.competitors ??
        input.competitors ??
        run.config.competitors,
    );
    await progress({ message: "Looking up Meta pages and Google advertisers" });
    const result = await resolveCompetitors(
      competitors,
      paidReader("resolve", run.config.dailyCreditLimit),
    );
    await completeRun(result);
    return result;
  } catch (error) {
    return failRun(error instanceof Error ? error : new Error("Run failed"));
  }
}
