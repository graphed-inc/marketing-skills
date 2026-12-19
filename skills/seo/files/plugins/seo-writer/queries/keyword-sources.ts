import { query } from "@graphed/cloud-sdk";
import { id, pageInput, projectInput, type WriterContext } from "../inputs.js";
import { readKeywordSources } from "../sources.js";

export default query(
  {
    input: projectInput.extend({
      listId: id.optional(),
      runId: id.optional(),
      ...pageInput,
    }),
  },
  (input, ctx: WriterContext) =>
    readKeywordSources(
      ctx.sql,
      input.projectId ?? ctx.settings.projectId,
      input.listId,
      input.limit,
      input.offset,
      input.runId,
    ),
);
