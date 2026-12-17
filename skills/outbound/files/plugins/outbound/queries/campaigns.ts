import { query } from "@graphed/cloud-sdk";
import { asc, desc } from "drizzle-orm";
import { empty, type ReadContext } from "../inputs.js";
import { campaigns } from "../tables.js";

export default query({ input: empty }, (_, { db }: ReadContext) =>
  db
    .select()
    .from(campaigns)
    .orderBy(desc(campaigns.managed), asc(campaigns.name)),
);
