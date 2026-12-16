"use strict";

// Persistence for the core-campaign automations (src/gcore.js). Schema in
// src/migrate.js (gcore_runs, gcore_negatives).

const { pool } = require("./db");

async function startRun({ trigger, batchKey }) {
  const { rows } = await pool.query(
    `INSERT INTO gcore_runs (trigger, batch_key) VALUES ($1, $2) RETURNING *`,
    [trigger, batchKey]
  );
  return rows[0];
}

async function finishRun(id, { alerts, weekly, stats, error }) {
  const { rows } = await pool.query(
    `UPDATE gcore_runs SET finished_at = now(), alerts = $2, weekly = $3, stats = $4, error = $5
      WHERE id = $1 RETURNING *`,
    [id, JSON.stringify(alerts || []), weekly ? JSON.stringify(weekly) : null, stats ? JSON.stringify(stats) : null, error || null]
  );
  return rows[0];
}

async function insertProposals(runId, proposals) {
  for (const p of proposals) {
    await pool.query(
      `INSERT INTO gcore_negatives (run_id, campaign_id, campaign_name, term, match_type, klass, reason, metrics)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [runId, p.campaignId, p.campaign, p.term, p.matchType, p.klass, p.reason, JSON.stringify(p.metrics || {})]
    );
  }
}

// Every term ever proposed, any status — the engine never proposes one twice.
async function priorNegativeKeys() {
  const { rows } = await pool.query(`SELECT campaign_id, lower(term) AS term, match_type FROM gcore_negatives`);
  return new Set(rows.map((r) => `${r.campaign_id}|${r.term}|${r.match_type}`));
}

async function lastFinishedRun() {
  const { rows } = await pool.query(
    `SELECT * FROM gcore_runs WHERE finished_at IS NOT NULL AND error IS NULL ORDER BY id DESC LIMIT 1`
  );
  return rows[0] || null;
}

async function getRun(id) {
  const { rows } = await pool.query(`SELECT * FROM gcore_runs WHERE id = $1`, [id]);
  return rows[0] || null;
}

async function listRuns(limit = 30) {
  const { rows } = await pool.query(
    `SELECT id, started_at, finished_at, trigger, stats, error, jsonb_array_length(alerts) AS alert_count, weekly IS NOT NULL AS has_weekly
       FROM gcore_runs ORDER BY id DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

async function negativesForRun(runId) {
  const { rows } = await pool.query(`SELECT * FROM gcore_negatives WHERE run_id = $1 ORDER BY (metrics->>'spend')::numeric DESC NULLS LAST, id`, [runId]);
  return rows;
}

async function pendingNegatives() {
  const { rows } = await pool.query(`SELECT * FROM gcore_negatives WHERE status = 'pending' ORDER BY run_id DESC, id`);
  return rows;
}

async function recentNegatives(limit = 200) {
  const { rows } = await pool.query(`SELECT * FROM gcore_negatives WHERE status <> 'pending' ORDER BY decided_at DESC NULLS LAST LIMIT $1`, [limit]);
  return rows;
}

async function getNegatives(ids) {
  const { rows } = await pool.query(`SELECT * FROM gcore_negatives WHERE id = ANY($1::bigint[])`, [ids]);
  return rows;
}

async function setNegative(id, { status, resourceName, error, by }) {
  const { rows } = await pool.query(
    `UPDATE gcore_negatives
        SET status = $2, resource_name = COALESCE($3, resource_name), error = $4, decided_at = now(), decided_by = $5
      WHERE id = $1 RETURNING *`,
    [id, status, resourceName || null, error || null, by || "dashboard"]
  );
  return rows[0];
}

// Atomically move pending (or failed, for a retry) → applying so a double click (or two open tabs) can
// never send the same negative to Google twice. Returns only the rows claimed.
async function claimPending(ids) {
  const { rows } = await pool.query(
    `UPDATE gcore_negatives SET status = 'applying' WHERE id = ANY($1::bigint[]) AND status IN ('pending', 'failed') RETURNING *`,
    [ids]
  );
  return rows;
}

// Ads already reported as disapproved (so the alert only names new ones).
async function reportedDisapprovedIds() {
  const { rows } = await pool.query(
    `SELECT DISTINCT a->'metrics'->>'adId' AS id FROM gcore_runs, jsonb_array_elements(alerts) a
      WHERE a->>'type' = 'disapproved_ad' AND a->'metrics'->>'adId' IS NOT NULL`
  );
  const ids = new Set(rows.map((r) => r.id));
  // Also carry the full list the last run saw (it may include ads first seen then).
  const last = await lastFinishedRun();
  for (const id of (last?.stats?.disapprovedAdIds || [])) ids.add(String(id));
  return ids;
}

module.exports = {
  startRun,
  finishRun,
  insertProposals,
  priorNegativeKeys,
  lastFinishedRun,
  getRun,
  listRuns,
  negativesForRun,
  pendingNegatives,
  recentNegatives,
  getNegatives,
  setNegative,
  claimPending,
  reportedDisapprovedIds,
};
