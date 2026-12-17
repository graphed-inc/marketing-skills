import { query } from "@graphed/cloud-sdk";
import {
  entityId,
  historyInput,
  pageInput,
  type AiSearchContext,
} from "../inputs.js";
import { promptAnswers } from "../history.js";
import { getProject } from "../projects.js";

export default query(
  { input: historyInput.extend({ promptId: entityId, ...pageInput }) },
  async (input, ctx: AiSearchContext) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    return promptAnswers(ctx.sql, input);
  },
);
