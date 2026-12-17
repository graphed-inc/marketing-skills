import { query } from "@graphed/cloud-sdk";
import { pageInput, projectInput, type WriterContext } from "../inputs.js";
import { readRuns } from "../run-history.js";

export default query(
  { input: projectInput.extend(pageInput) },
  async (input, ctx: WriterContext) => {
    const rows = await readRuns(
      ctx.sql,
      input.projectId ?? ctx.settings.projectId,
      null,
      input.limit + 1,
      input.offset,
    );
    return {
      runs: rows.slice(0, input.limit),
      nextOffset: rows.length > input.limit ? input.offset + input.limit : null,
    };
  },
);
