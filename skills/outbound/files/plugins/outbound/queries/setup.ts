import { query } from "@graphed/cloud-sdk";
import { empty, type ReadContext } from "../inputs.js";
import { loadSetup } from "../storage.js";

export default query({ input: empty }, (_, { db, settings }: ReadContext) =>
  loadSetup(db, settings),
);
