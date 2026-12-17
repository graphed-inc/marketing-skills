import type { WarehouseValue } from "@graphed/cloud-sdk";
import { z } from "zod";
import { brandBlock, normKey } from "./brand-guard.js";
import type { Settings } from "./settings-shared.js";

const keywordRow = z.object({
  keyword: z.string(),
  search_volume: z.coerce.number().finite(),
});
export function catalogKeywords(
  output: WarehouseValue,
  config: Settings,
  target: string,
) {
  const terms = new Map<string, number>();
  const walk = (item: WarehouseValue | undefined): void => {
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (!item || typeof item !== "object") return;
    const parsed = keywordRow.safeParse(item);
    if (parsed.success) {
      const term = normKey(parsed.data.keyword);
      const volume = parsed.data.search_volume;
      if (
        term.split(" ").length >= 2 &&
        term.length <= 80 &&
        volume >= 10 &&
        term !== target &&
        !brandBlock(config, term)
      )
        terms.set(term, Math.max(terms.get(term) ?? 0, volume));
      return;
    }
    for (const key of ["tasks", "result", "results", "items", "keywords"])
      walk(item[key]);
  };
  walk(output);
  return [...terms.entries()]
    .sort(([a, av], [b, bv]) => bv - av || a.localeCompare(b))
    .slice(0, 25)
    .map(([term, volume]) => ({ term, volume }));
}
