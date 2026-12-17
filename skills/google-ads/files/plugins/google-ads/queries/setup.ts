import { query } from "@graphed/cloud-sdk";
import { empty, type ReadContext } from "../inputs.js";
import { readSetup } from "../storage.js";
export default query({ input: empty }, (_, { db, settings }: ReadContext) =>
  readSetup(db, settings),
);
