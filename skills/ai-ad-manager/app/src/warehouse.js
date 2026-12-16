"use strict";

// Thin client for the Graphed account warehouse (read-only ClickHouse).
// In hosted services and in `graphed dev run`, GRAPHED_WAREHOUSE_URL and
// GRAPHED_TOKEN are injected automatically by the platform.

const WAREHOUSE_URL = process.env.GRAPHED_WAREHOUSE_URL;
const TOKEN = process.env.GRAPHED_TOKEN;

/**
 * Run a SQL query against the warehouse.
 * @param {string} sql  SQL with %(name)s placeholders for parameters.
 * @param {object} [parameters]  Values keyed by placeholder name.
 * @returns {Promise<{columns: string[], results: object[]}>}
 */
async function query(sql, parameters = {}) {
  if (!WAREHOUSE_URL || !TOKEN) {
    throw new Error(
      "Warehouse env missing. Run via `graphed dev run -- npm start` locally, " +
        "or deploy to Graphed where GRAPHED_WAREHOUSE_URL/GRAPHED_TOKEN are injected."
    );
  }
  const res = await fetch(WAREHOUSE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql, parameters }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Warehouse query failed (${res.status}): ${body.slice(0, 500)}`);
  }
  return res.json();
}

module.exports = { query };
