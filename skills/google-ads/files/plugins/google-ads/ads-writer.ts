import type { z } from "zod";
import type { matchType } from "./domain-shared.js";
type Keyword = { text: string; matchType: z.output<typeof matchType> };
export type AdsOperation =
  | {
      campaignCriterionOperation: {
        create: { campaign: string; negative: true; keyword: Keyword };
      };
    }
  | {
      adGroupCriterionOperation: {
        create: {
          adGroup: string;
          status?: "ENABLED";
          negative?: true;
          keyword: Keyword;
        };
      };
    }
  | {
      adGroupOperation: {
        update: { resourceName: string; status: "PAUSED" };
        updateMask: "status";
      };
    }
  | {
      adGroupOperation: {
        create: {
          resourceName: string;
          name: string;
          campaign: string;
          status: "ENABLED";
          type: "SEARCH_STANDARD";
        };
      };
    }
  | {
      adGroupAdOperation: {
        create: {
          adGroup: string;
          status: "ENABLED";
          ad: {
            finalUrls: string[];
            responsiveSearchAd: {
              headlines: { text: string; pinnedField?: "HEADLINE_1" }[];
              descriptions: { text: string }[];
            };
          };
        };
      };
    }
  | {
      campaignBudgetOperation: {
        update: { resourceName: string; amountMicros: number };
        updateMask: "amount_micros";
      };
    };

export type AdsMutate = {
  mutateOperations: AdsOperation[];
  validateOnly: false;
};
export type AdsMutateResult =
  | { ok: true; resourceNames: string[] }
  | { ok: false; reason: string };
export interface AdsWriter {
  apply(mutate: AdsMutate): Promise<AdsMutateResult>;
}
export const unavailableWriter: AdsWriter = {
  async apply() {
    return { ok: false, reason: "platform" };
  },
};
export function createAdsWriter(): AdsWriter {
  return unavailableWriter;
}
