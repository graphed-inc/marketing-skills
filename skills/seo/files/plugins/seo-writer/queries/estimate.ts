import { query } from "@graphed/cloud-sdk";
import { estimate } from "../budget.js";
import { draftPlan } from "../draft.js";
import { draftGrounding } from "../inventory.js";
import { id, projectInput, type WriterContext } from "../inputs.js";
import {
  latestBrief,
  latestDraft,
  readItem,
  readProfile,
} from "../queue-storage.js";
import { getProject } from "../sources.js";
import { spentToday } from "../usage-storage.js";

export default query(
  { input: projectInput.extend({ itemId: id.optional() }) },
  async ({ projectId = undefined, itemId }, ctx: WriterContext) => {
    const project = projectId ?? ctx.settings.projectId;
    const item = itemId ? await readItem(ctx.sql, project, itemId) : null;
    const brief = item ? await latestBrief(ctx.sql, item.id) : null;
    const spent = await spentToday(ctx.sql, project);
    if (!brief || !item) return estimate(ctx.settings.dailyCreditLimit, spent);

    const [researchProject, profile, previous] = await Promise.all([
      getProject(ctx.sql, project),
      readProfile(ctx.sql, project),
      latestDraft(ctx.sql, item.id),
    ]);
    const plan = draftPlan({
      brief: brief.result,
      keyword: item.keyword,
      language: researchProject.language,
      ...(await draftGrounding(
        ctx.sql,
        researchProject,
        previous,
        brief.result.refreshUrl,
      )),
      profile: profile?.voice ?? ctx.settings.voice,
    });
    return estimate(ctx.settings.dailyCreditLimit, spent, plan);
  },
);
