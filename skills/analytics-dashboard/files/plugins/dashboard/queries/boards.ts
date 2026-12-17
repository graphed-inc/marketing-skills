import { query } from "@graphed/cloud-sdk";
import { empty } from "../inputs.js";
import { listBoards } from "../storage.js";

export default query({ input: empty }, (_, { db }) => listBoards(db));
