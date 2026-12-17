import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { overviewInput, type SeoContext } from "../inputs.js";
import { readRankHistories } from "./rankings.js";

export default query(
  {
    input: overviewInput.extend({
      keyword: z.string().min(1),
      historyDays: z.number().int().min(2).max(180).default(90),
    }),
  },
  async (input, ctx: Pick<SeoContext, "sql" | "settings">) =>
    (await readRankHistories(input, ctx)).get(input.keyword) ?? [],
);
