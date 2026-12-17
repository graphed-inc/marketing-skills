import { action } from "@graphed/cloud-sdk";
import { columnFields, concurrency, key, sheetRef } from "../inputs.js";
import { addColumn, assertIdle } from "../storage.js";

export default action(
  {
    input: sheetRef.merge(columnFields).extend({ id: key.optional() }),
    concurrency,
  },
  async ({ sheetId, id, ...draft }, { db }) => {
    await assertIdle(db);
    return addColumn(db, sheetId, draft, id);
  },
);
