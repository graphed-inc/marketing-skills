import { query } from "@graphed/cloud-sdk";
import { itemInput, type WriterContext } from "../inputs.js";
import { latestBrief, readItem } from "../queue-storage.js";

export default query(
  { input: itemInput },
  async (input, ctx: WriterContext) => {
    const item = await readItem(
      ctx.sql,
      input.projectId ?? ctx.settings.projectId,
      input.itemId,
    );
    return {
      itemId: item.id,
      keyword: item.keyword,
      ...(item.searchConsole ? { searchConsole: item.searchConsole } : {}),
      brief: await latestBrief(ctx.sql, item.id),
    };
  },
);
