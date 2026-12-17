import { z } from "zod";

const maxReplyBytes = 4096;
export const retainedMappingRuns = 3;

const replyMetadata = z.object({
  text: z.string().optional(),
  finishReason: z.string().optional(),
  stopReason: z.string().optional(),
  usage: z.record(z.string(), z.number()).optional(),
});

export type MappingReplyMetadata = {
  text: string | null;
  finishReason: string | null;
  stopReason: string | null;
  usage: Record<string, number> | null;
};

export function readMappingReplyMetadata(reply: object): MappingReplyMetadata {
  const parsed = replyMetadata.safeParse(reply);
  const { text, finishReason, stopReason, usage } = parsed.success ? parsed.data : {};
  const bytes = new TextEncoder().encode(text ?? "");
  return {
    text: text === undefined
      ? null
      : new TextDecoder().decode(bytes.subarray(0, maxReplyBytes), { stream: true }),
    finishReason: finishReason ?? null,
    stopReason: stopReason ?? null,
    usage: usage ?? null,
  };
}

export type MappingDropReason =
  | "excerptMismatch"
  | "needNotStated"
  | "unknownId"
  | "invalidCell"
  | "invalidRow"
  | "duplicate"
  | "overCap"
  | "emptyReply"
  | "invalidReply"
  | "requestFailed"
  | "repairUsed"
  | "noUsableTags";

export type MappingDrop = (reason: MappingDropReason, count?: number) => void;

export type MappingBatch = {
  sentIds: number[];
  itemIds: (number | string)[];
  counts: Partial<Record<MappingDropReason, number>>;
  replies: (MappingReplyMetadata & {
    label: string;
    sentIds: number[];
    itemIds: (string | number)[];
    echoedIds: number[];
  })[];
};
