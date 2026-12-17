import { query } from "@graphed/cloud-sdk";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { rows, sheets } from "../tables.js";

export default query({ input: z.object({}) }, async (_input, { db }) =>
  db
    .select({
      id: sheets.id,
      name: sheets.name,
      kind: sheets.kind,
      createdAt: sheets.createdAt,
      rowCount: sql<number>`count(${rows.id})::int`,
    })
    .from(sheets)
    .leftJoin(rows, eq(sheets.id, rows.sheetId))
    .groupBy(sheets.id)
    .orderBy(desc(sheets.createdAt), sheets.id),
);
