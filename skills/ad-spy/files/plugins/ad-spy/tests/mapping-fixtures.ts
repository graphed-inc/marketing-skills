import type { WarehouseValue } from "@graphed/cloud-sdk";

/** Cell rows as a provider replies with them, from [item, persona, need, weight]. */
export function namedCellRows(rows: WarehouseValue[][], phrase?: string) {
  return rows.map(([item, persona, need, weight]) => ({
    item: item ?? null,
    persona: persona ?? null,
    need: need ?? null,
    weight: weight ?? null,
    ...(phrase !== undefined && { statesNeed: true, supportingPhrase: phrase }),
  }));
}
