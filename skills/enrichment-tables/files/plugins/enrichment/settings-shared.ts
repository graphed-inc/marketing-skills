import { z } from "zod";

export const settings = z.object({
  dailyCreditLimit: z.number().finite().min(0).max(1_000_000).default(100),
  confirmAbove: z.number().finite().min(0).max(1_000_000).default(0),
});
export type Settings = z.output<typeof settings>;
