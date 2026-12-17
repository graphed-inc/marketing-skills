import { query } from "@graphed/cloud-sdk";
import { empty, type ReadContext } from "../inputs.js";
import { readSetup } from "../storage.js";

export default query(
  { input: empty },
  async (_, { db, settings }: ReadContext) => {
    const state = await readSetup(db, settings.defaultRange);
    return {
      ...state,
      values: {
        ...state.values,
        defaultRange: state.values.defaultRange ?? settings.defaultRange,
      },
      suggestionsEnabled: settings.suggestions,
    };
  },
);
