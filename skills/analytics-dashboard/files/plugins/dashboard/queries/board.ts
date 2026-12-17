import { query } from "@graphed/cloud-sdk";
import { readBoardSnapshot } from "../board-snapshots.js";
import { boardSelection } from "../inputs.js";

export default query({ input: boardSelection }, readBoardSnapshot);
