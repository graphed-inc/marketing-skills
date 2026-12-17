import { query } from "@graphed/cloud-sdk";
import { empty, adIdentifier } from "../inputs.js";
import { adDetail } from "../library.js";

export default query(
  { input: empty.extend({ id: adIdentifier }) },
  ({ id }, { db }) => adDetail(db, id),
);
