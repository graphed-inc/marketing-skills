import { z } from "zod";
import {
  competitors,
  entityId,
  keyword,
  projectInput,
  projectName,
} from "./inputs.js";

export const listRefreshKeywordCap = 200;

export const listInput = projectInput.extend({ listId: entityId });
export const createListInput = listInput.extend({ name: projectName });
export const listCompetitorsInput = listInput.extend({ competitors });
export const metrics = z.strictObject({
  volume: z.number().nonnegative().nullable().optional(),
  kd: z.number().min(0).max(100).nullable().optional(),
  cpc: z.number().nonnegative().nullable().optional(),
  intent: z.string().nullable().optional(),
  avgRd: z.number().nonnegative().nullable().optional(),
  aio: z.boolean().optional(),
  trend: z.array(z.number()).optional(),
});
export const listKeywordsInput = listInput.extend({
  keywords: z
    .array(z.union([keyword, metrics.extend({ keyword })]))
    .min(1)
    .max(5000),
});
export const removeListKeywordsInput = listInput.extend({
  keywords: z.array(keyword).min(1).max(5000),
});
