import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { reviewEstimate } from "../estimate.js";
export default query(
  { input: z.object({ ai: z.boolean().default(false) }) },
  async ({ ai }) => reviewEstimate(ai),
);
