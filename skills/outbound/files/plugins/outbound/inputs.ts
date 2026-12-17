import type { ActionContext, QueryContext } from "@graphed/cloud-sdk";
import { z } from "zod";
import { draftStatuses } from "./domain-shared.js";
import { BATCH_LIMIT } from "./estimate.js";
import { models, vendorId } from "./settings-shared.js";

export type ReadContext = QueryContext & {
  settings: import("./settings-shared.js").Settings;
};
export type WriteContext = ActionContext & {
  settings: import("./settings-shared.js").Settings;
};
export const empty = z.strictObject({});
export const id = z.strictObject({ id: vendorId });
export const campaignId = z.strictObject({ campaignId: vendorId });
export const page = z.strictObject({
  page: z.number().int().min(0).max(1000).default(0),
  campaignId: vendorId.optional(),
  search: z.string().trim().max(120).default(""),
});
export const inboxFilter = page.extend({
  status: z.enum(draftStatuses).optional(),
});
export const confirmed = z.strictObject({
  confirmed: z.literal(true),
  attempt: z.uuid(),
});
export const oneDraft = confirmed.extend({ threadId: vendorId });
export const batchDraft = confirmed.extend({
  campaignId: vendorId.optional(),
  count: z.number().int().min(1).max(BATCH_LIMIT).default(BATCH_LIMIT),
});
export const estimateInput = z.strictObject({
  count: z.number().int().min(1).max(BATCH_LIMIT).default(1),
  model: z.enum(models).optional(),
  inputChars: z.number().int().min(0).max(65_000).optional(),
  structured: z.boolean().default(true),
});
const tester = confirmed.extend({ campaignId: vendorId.optional() });
export const testInput = z.discriminatedUnion("kind", [
  tester.extend({
    kind: z.literal("starter"),
    copy: z.string().trim().min(10).max(12_000),
  }),
  tester.extend({
    kind: z.literal("sample"),
    markdown: z.string().trim().min(40).max(12_000),
    sample: z.string().trim().min(1).max(12_000),
  }),
]);
export const savePlaybookInput = campaignId.extend({
  markdown: z.string().trim().min(40).max(12_000),
});
export const editDraftInput = id.extend({
  subject: z.string().trim().max(240).optional(),
  body: z.string().trim().min(1).max(8000).optional(),
});
export const sendInput = confirmed.extend({ id: vendorId });
export const saveSettingsInput = z.strictObject({
  sync: z.boolean(),
  dailyCreditLimit: z.number().min(0).max(1000),
  model: z.enum(models),
  confirmed: z.literal(true).optional(),
});
export const concurrency = {
  key: "outbound:automation",
  limit: 1,
  onFull: "queue",
} as const;
