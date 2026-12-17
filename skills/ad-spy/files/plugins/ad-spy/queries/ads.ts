import { query } from "@graphed/cloud-sdk";
import { library, libraryInput } from "../library.js";

export default query({ input: libraryInput }, (input, { db }) =>
  library(db, input),
);
