import { query } from "@graphed/cloud-sdk";
import { page, type ReadContext } from "../inputs.js";
import { listLeads } from "../read-storage.js";

export default query({ input: page }, (input, { db }: ReadContext) =>
  listLeads(db, input),
);
