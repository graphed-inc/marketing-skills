import { query } from "@graphed/cloud-sdk";
import { estimateInput, type ReadContext } from "../inputs.js";
import { issueQuote } from "../quote.js";
import { prepareQuote } from "../quotes-storage.js";

export default query(
  { input: estimateInput },
  async (input, { db, settings }: ReadContext) => {
    const { estimate, secret, request } = await prepareQuote(
      db,
      settings,
      input,
    );
    return {
      ...estimate,
      token: issueQuote(secret, request),
      requiresConfirmation: request.requiresConfirmation,
    };
  },
);
