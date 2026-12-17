import { query } from "@graphed/cloud-sdk";
import { empty, type ReadContext } from "../inputs.js";
import { listSources } from "../warehouse.js";
export default query({ input: empty }, (_, { tools }: ReadContext) =>
  listSources(tools.warehouse),
);
