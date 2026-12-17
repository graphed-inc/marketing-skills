import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { ReadContext } from "../inputs.js";
import { readSetup } from "../storage.js";

export default query(
  { input: z.object({}) },
  async (_input, { db, settings }: ReadContext) => readSetup(db, settings),
);
