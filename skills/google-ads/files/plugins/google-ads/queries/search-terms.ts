import { query } from "@graphed/cloud-sdk";
import { and, desc, eq } from "drizzle-orm";
import { normKey } from "../brand-guard.js";
import { classify } from "../classify.js";
import type { SearchTerm } from "../domain-shared.js";
import { searchInput, type ReadContext } from "../inputs.js";
import { listKeywords } from "../keywords.js";
import { daysBefore } from "../scoreboard.js";
import { listSearchTerms } from "../search-terms.js";
import { accountKey, readSetup } from "../storage.js";
import { reviews } from "../tables.js";
import { sourceReader } from "../warehouse.js";

const pageSize = 20;
export default query(
  { input: searchInput },
  async ({ page, search, campaign, classification }, ctx: ReadContext) => {
    const { config } = await readSetup(ctx.db, ctx.settings);
    const source = await sourceReader(
      ctx.tools.warehouse,
      config.warehouseSchema,
    );
    const [keywords, [latest]] = await Promise.all([
      listKeywords(source, config),
      ctx.db
        .select({ terms: reviews.terms, createdAt: reviews.createdAt })
        .from(reviews)
        .where(
          and(
            eq(reviews.account, accountKey(config)),
            eq(reviews.status, "completed"),
          ),
        )
        .orderBy(desc(reviews.createdAt))
        .limit(1),
    ]);
    const fresh =
      latest &&
      latest.createdAt.slice(0, 10) >=
        daysBefore(new Date().toISOString().slice(0, 10), 1);
    const known = new Map(
      (fresh ? (latest.terms ?? []) : []).map((row) => [
        normKey(row.term),
        row.classification,
      ]),
    );
    const label = (row: SearchTerm): SearchTerm => {
      const ruled = classify(config, row.term, keywords);
      return {
        ...row,
        classification:
          ruled === "unclassified"
            ? (known.get(normKey(row.term)) ?? ruled)
            : ruled,
      };
    };
    if (!classification) {
      const batch = await listSearchTerms(source, config, {
        offset: page * pageSize,
        limit: pageSize + 1,
        search,
        campaign,
      });
      return {
        rows: batch.slice(0, pageSize).map(label),
        hasMore: batch.length > pageSize,
      };
    }
    const rows: SearchTerm[] = [];
    const start = page * pageSize;
    const batchSize = 500;
    let matches = 0;
    for (
      let offset = 0;
      offset < 10_000 && rows.length <= pageSize;
      offset += batchSize
    ) {
      const batch = await listSearchTerms(source, config, {
        offset,
        limit: batchSize,
        search,
        campaign,
      });
      for (const item of batch.map(label)) {
        if (item.classification !== classification) continue;
        if (matches++ >= start) rows.push(item);
      }
      if (batch.length < batchSize) break;
    }
    return { rows: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  },
);
