import { query } from "@graphed/cloud-sdk";
import { inboxFilter, type ReadContext } from "../inputs.js";
import { unibox } from "../read-storage.js";

export default query({ input: inboxFilter }, (input, { db }: ReadContext) =>
  unibox(db, input),
);
