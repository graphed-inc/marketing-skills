import type { WarehouseValue } from "@graphed/cloud-sdk";
import { z } from "zod";
import { entityId } from "./inputs.js";
import { dataForSeo, number, record, string } from "./tool-results.js";

export const lighthousePagesPerProject = 4;
export const scheduledLighthouseRequestCap = 20;

export const auditInput = z.strictObject({
  projectId: entityId.optional(),
  maxPages: z.number().int().min(0).max(300).default(30),
  lighthouse: z.boolean().default(true),
});

export function lighthouseResult(url: string, output: WarehouseValue) {
  const result = dataForSeo(output);
  const categories = record(result.categories);
  const audits = record(result.audits);
  const score = (key: string) => {
    const fraction = number(record(categories[key]).score);
    return fraction === null ? null : Math.round(fraction * 100);
  };
  const metric = (key: string, precision = 1) => {
    const value = number(record(audits[key]).numericValue);
    return value === null ? null : Math.round(value * precision) / precision;
  };
  const failed = Object.entries(audits)
    .flatMap(([id, value]) => {
      const row = record(value);
      const score = number(row.score);
      const mode = string(row.scoreDisplayMode);
      return score === null ||
        score >= 0.9 ||
        !["numeric", "binary", "metricSavings"].includes(mode ?? "")
        ? []
        : [
            {
              id,
              title: string(row.title) ?? id,
              value: string(row.displayValue),
              score,
            },
          ];
    })
    .sort((a, b) => a.score - b.score)
    .slice(0, 12);

  return {
    url,
    lighthouse: Object.keys(categories).length > 0,
    scores: {
      performance: score("performance"),
      accessibility: score("accessibility"),
      bestPractices: score("best-practices"),
      seo: score("seo"),
    },
    lcp: metric("largest-contentful-paint"),
    fcp: metric("first-contentful-paint"),
    tbt: metric("total-blocking-time"),
    speedIndex: metric("speed-index"),
    cls: metric("cumulative-layout-shift", 1000),
    failed,
  };
}
