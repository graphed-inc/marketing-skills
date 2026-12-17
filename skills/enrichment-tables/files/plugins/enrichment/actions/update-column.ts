import { action } from "@graphed/cloud-sdk";
import { columnFields, columnRef, concurrency } from "../inputs.js";
import { editColumn } from "../storage.js";

export default action(
  { input: columnRef.merge(columnFields), concurrency },
  async ({ sheetId, columnId, ...draft }, { db }) => {
    return editColumn(db, sheetId, columnId, draft);
  },
);
