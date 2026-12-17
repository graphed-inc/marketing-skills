import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { demoColumns } from "../demo-shared.js";
import { estimateColumns } from "../estimate.js";
import { publicPresets, publicSources } from "../presets.js";

export default query({ input: z.object({}) }, async () => ({
  presets: publicPresets(),
  sources: publicSources(),
  suggestions: demoColumns([]).map((draft, position) => ({
    name: draft.name,
    cost: estimateColumns(
      [
        {
          ...draft,
          position,
          id: draft.name,
          sheetId: "",
          autoUpdate: false,
          presetId: null,
        },
      ],
      1,
    ).perRow.label,
  })),
}));
