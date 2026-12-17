import { action } from "@graphed/cloud-sdk";
import { z } from "zod";
import { boardInput, id } from "../inputs.js";
import { saveBoard } from "../workflows/save-board.js";

export default action(
  { input: z.object({ id: id.optional(), config: boardInput }) },
  saveBoard,
);
