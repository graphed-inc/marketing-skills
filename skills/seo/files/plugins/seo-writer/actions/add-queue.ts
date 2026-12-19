import { action } from "@graphed/cloud-sdk";
import {
  priority,
  projectInput,
  sourceSelection,
  type WriterContext,
} from "../inputs.js";
import { addQueue } from "../queue-storage.js";

export default action(
  {
    input: projectInput.extend({ selection: sourceSelection, priority }),
  },
  (input, ctx: WriterContext) =>
    addQueue(
      ctx.sql,
      input.projectId ?? ctx.settings.projectId,
      input.selection,
      input.priority,
      ctx.tools.warehouse,
    ),
);
