import { query } from "@graphed/cloud-sdk";
import { id, type ReadContext } from "../inputs.js";
import { getCampaign } from "../storage.js";

export default query({ input: id }, ({ id }, { db }: ReadContext) =>
  getCampaign(db, id),
);
