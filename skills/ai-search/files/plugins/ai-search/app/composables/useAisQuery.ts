import { useQuery } from "#imports";
import type { MaybeRefOrGetter } from "vue";
import type { z } from "zod";
import { aisQuerySchemas } from "../utils/ais-query-schemas";

type QueryName = keyof typeof aisQuerySchemas;
export type AisResult<K extends QueryName> = z.output<
  (typeof aisQuerySchemas)[K]
>;
const schemas: { [K in QueryName]: z.ZodType<AisResult<K>> } = aisQuerySchemas;
type Json = z.output<ReturnType<typeof z.json>>;

export function useAisQuery<K extends QueryName>(
  name: K,
  input: MaybeRefOrGetter<Json> = {},
) {
  return useQuery<AisResult<K>>(
    `ai-search/queries/${name}`,
    input,
    schemas[name],
    {
      awaitInitial: false,
    },
  );
}
