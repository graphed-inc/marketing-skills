import { query, type AppDatabase, type QueryTools } from "@graphed/cloud-sdk";
import { z } from "zod";
import { identifier, type Settings } from "../inputs.js";
import { readEstimate } from "../source-catalog.js";

export default query(
  { input: z.object({ schema: identifier }) },
  async (
    { schema },
    {
      db,
      tools,
      settings,
    }: {
      db: AppDatabase;
      tools: Pick<QueryTools, "warehouse">;
      settings: Pick<Settings, "suggestions">;
    },
  ) => {
    if (!settings.suggestions) return null;
    const { estimate, asOf, stale } = await readEstimate(schema, { db, tools });
    return {
      label: estimate?.label ?? null,
      fingerprint: estimate?.fingerprint ?? null,
      asOf,
      stale,
    };
  },
);
