import { useQuery } from "#imports";
import {
  inject,
  type InjectionKey,
  type MaybeRefOrGetter,
  type Ref,
} from "vue";
import type { z } from "zod";
import type ad from "../../queries/ad";
import type ads from "../../queries/ads";
import type cell from "../../queries/cell";
import type competitors from "../../queries/competitors";
import type estimate from "../../queries/estimate";
import type gapMatrix from "../../queries/gap-matrix";
import type recentRuns from "../../queries/recent-runs";
import type setupSummary from "../../queries/setup-summary";
import type setup from "../../queries/setup";
import type usage from "../../queries/usage";

type Queries = {
  ad: typeof ad;
  ads: typeof ads;
  cell: typeof cell;
  competitors: typeof competitors;
  estimate: typeof estimate;
  "gap-matrix": typeof gapMatrix;
  "recent-runs": typeof recentRuns;
  setup: typeof setup;
  "setup-summary": typeof setupSummary;
  usage: typeof usage;
};
export type AsResult<K extends keyof Queries> = Awaited<
  ReturnType<Queries[K]["handler"]>
>;
export type AsJson = z.output<ReturnType<typeof z.json>>;

export const asWorkspaceQueriesReady: InjectionKey<Ref<boolean>> = Symbol();

export function useAsQuery<K extends keyof Queries>(
  name: K,
  input: MaybeRefOrGetter<AsJson | undefined> = {},
  options?: { ssr?: boolean },
) {
  return useQuery<AsResult<K>>(`ad-spy/queries/${name}`, input, undefined, {
    awaitInitial: false,
    enabled: inject(asWorkspaceQueriesReady, undefined),
    ...options,
  });
}
