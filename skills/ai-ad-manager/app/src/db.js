"use strict";

// Data access for the launch queue + audit trail (schema in src/migrate.js).
// Uses a single pooled pg client. DATABASE_URL is injected by Graphed.

const { Pool } = require("pg");
const { badStorageKey } = require("./guards");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

function enabled() {
  return Boolean(process.env.DATABASE_URL);
}

async function createLaunch({ channel, adSetId, package: pkg }) {
  const { rows } = await pool.query(
    `INSERT INTO launches (channel, status, ad_set_id, package)
     VALUES ($1, 'pending_approval', $2, $3)
     RETURNING *`,
    [channel, adSetId, pkg]
  );
  return rows[0];
}

async function listLaunches(status) {
  const { rows } = status
    ? await pool.query(`SELECT * FROM launches WHERE status = $1 ORDER BY created_at DESC LIMIT 100`, [status])
    : await pool.query(`SELECT * FROM launches ORDER BY created_at DESC LIMIT 100`);
  return rows;
}

async function getLaunch(id) {
  const { rows } = await pool.query(`SELECT * FROM launches WHERE id = $1`, [id]);
  return rows[0] || null;
}

async function updateLaunch(id, { status, externalId, error }) {
  const { rows } = await pool.query(
    `UPDATE launches
        SET status      = COALESCE($2, status),
            external_id = COALESCE($3, external_id),
            error       = $4,
            updated_at  = now()
      WHERE id = $1
      RETURNING *`,
    [id, status || null, externalId || null, error || null]
  );
  return rows[0] || null;
}

// Move a launch from one status to another only if it is still in the first
// one. Returns the row, or null when another request got there first. Two
// people approving the same launch at once: exactly one claim wins.
async function claimLaunch(id, fromStatus, toStatus) {
  const { rows } = await pool.query(
    `UPDATE launches
        SET status = $3, error = NULL, updated_at = now()
      WHERE id = $1 AND status = $2
      RETURNING *`,
    [id, fromStatus, toStatus]
  );
  return rows[0] || null;
}

async function addEvent(launchId, { actor, action, detail }) {
  await pool.query(
    `INSERT INTO launch_events (launch_id, actor, action, detail)
     VALUES ($1, $2, $3, $4)`,
    [launchId, actor || "system", action, detail || null]
  );
}

// Merge a partial patch into a launch's package JSONB (the launch record is the
// authoritative source for what gets pushed). Only pending launches are editable.
async function patchPackage(id, patch) {
  const { rows } = await pool.query(
    `UPDATE launches
        SET package = package || $2::jsonb, updated_at = now()
      WHERE id = $1 AND status = 'pending_approval'
      RETURNING *`,
    [id, JSON.stringify(patch)]
  );
  return rows[0] || null;
}

// Hard-delete a launch + its audit events. Used to clear out terminal test rows
// from the approvals history (there is no soft-archive; these are junk rows).
async function deleteLaunch(id) {
  await pool.query(`DELETE FROM launch_events WHERE launch_id = $1`, [id]);
  const { rowCount } = await pool.query(`DELETE FROM launches WHERE id = $1`, [id]);
  return rowCount > 0;
}

// Currently-live launched ads: pushed and not yet replaced by a newer version.
// Feeds the "Launched ads" management table (both channels).
async function listLaunched() {
  const { rows } = await pool.query(
    `SELECT * FROM launches
      WHERE status = 'pushed' AND superseded_by IS NULL
      ORDER BY created_at DESC LIMIT 200`
  );
  return rows;
}

// Versioned replace: create a new pending launch from a parent's package + a copy
// patch, linked back to the parent. Approving+pushing it supersedes the parent.
async function createRevision(parentId, patch) {
  const parent = await getLaunch(parentId);
  if (!parent) return null;
  const pkg = { ...parent.package, ...patch };
  const { rows } = await pool.query(
    `INSERT INTO launches (channel, status, ad_set_id, package, parent_id)
     VALUES ($1, 'pending_approval', $2, $3, $4)
     RETURNING *`,
    [parent.channel, parent.ad_set_id, pkg, parentId]
  );
  return rows[0];
}

// Re-queue a terminal launch: clone its package into a NEW pending_approval launch
// so it goes back through the same approve gate, leaving the original row in history
// as the record of what happened. `targets` (optional) narrows the fan-out to a
// subset — normally just the ad sets that failed. Linked via retry_of, NOT
// parent_id: parent_id means "this replaces a live ad" and pauses it on push.
async function createRetry(sourceId, { targets, patch } = {}) {
  const src = await getLaunch(sourceId);
  if (!src) return null;
  const pkg = { ...(src.package || {}), ...(patch || {}) };
  delete pkg.results; // per-target outcomes of the previous attempt
  pkg.retryOf = Number(sourceId);
  if (Array.isArray(targets) && targets.length) {
    pkg.targets = targets;
    pkg.adSetId = targets[0].adSetId;
    pkg.adSetName = targets[0].adSetName;
  }
  const adSetId = (pkg.targets && pkg.targets[0] && pkg.targets[0].adSetId) || src.ad_set_id;
  const { rows } = await pool.query(
    `INSERT INTO launches (channel, status, ad_set_id, package, retry_of)
     VALUES ($1, 'pending_approval', $2, $3, $4)
     RETURNING *`,
    [src.channel, adSetId, pkg, Number(sourceId)]
  );
  return rows[0];
}

// Store per-target push outcomes on a launch's package (multi-target fan-out).
// Merges regardless of status (unlike patchPackage, which only edits pending rows).
async function setResults(id, results) {
  await pool.query(
    `UPDATE launches SET package = package || $2::jsonb, updated_at = now() WHERE id = $1`,
    [id, JSON.stringify({ results })]
  );
}

// Mark an old launch replaced by a newer one (called after the new one pushes).
async function markSuperseded(oldId, newId) {
  const { rows } = await pool.query(
    `UPDATE launches SET superseded_by = $2, status = 'superseded', updated_at = now()
      WHERE id = $1 RETURNING *`,
    [oldId, newId]
  );
  return rows[0] || null;
}

// --- Creative library --------------------------------------------------------
// Creative agents and bin/stage-creative.js write here; the dashboard reads it.
// Object fields (audience/angle/copy/editor/image_keys/meta) are JSONB.

const CREATIVE_COLS = [
  "source", "run_date", "run_slug", "channel", "name", "status", "rank", "built",
  "audience", "angle", "copy", "image_key", "image_keys", "editor", "fingerprint",
  "design_url", "launch_id", "external_id", "meta",
  "rating", "rating_note", "rated_at", "media_type", "video_keys",
];
// JSON fields that MERGE on patch (partial updates: copy.cta, editor.verdict, …).
const CREATIVE_JSON = new Set(["audience", "angle", "copy", "editor", "meta"]);
// JSON fields that REPLACE wholesale on patch — image_keys is always a full
// {square,vertical,horizontal} object; fingerprint is a full signature object.
// Merging with `||` (esp. against null) corrupts these, so always replace.
const CREATIVE_JSON_SET = new Set(["image_keys", "video_keys", "fingerprint"]);

// Storage keys on a creative are served back as presigned URLs, so only this
// app's own creatives/ and references/ objects may be stored (guards.isStorageKey).
function assertCreativeKeys(f) {
  const fields = { image_key: f.image_key, image_keys: f.image_keys, video_keys: f.video_keys, "meta.source_key": (f.meta || {}).source_key };
  for (const [name, v] of Object.entries(fields)) {
    const bad = badStorageKey(v);
    if (bad !== null) throw new Error(`${name}: storage key outside creatives/ or references/`);
  }
}

async function createCreative(fields) {
  assertCreativeKeys(fields);
  const cols = [];
  const vals = [];
  const params = [];
  let i = 1;
  for (const col of CREATIVE_COLS) {
    if (fields[col] === undefined) continue;
    const isJson = CREATIVE_JSON.has(col) || CREATIVE_JSON_SET.has(col);
    cols.push(col);
    vals.push(isJson ? `$${i}::jsonb` : `$${i}`);
    params.push(isJson ? JSON.stringify(fields[col]) : fields[col]);
    i++;
  }
  const { rows } = await pool.query(
    `INSERT INTO creatives (${cols.join(", ")}) VALUES (${vals.join(", ")}) RETURNING *`,
    params
  );
  return rows[0];
}

// Library listing. Joins the linked launch so a card can tell the truth about what
// happened to a push: creatives.status flips to 'pushed' the moment a launch is
// queued, but that launch can later fail at the platform — the card needs to show
// that (and offer a re-push) instead of looking permanently shipped.
async function listCreatives({ status, source, channel, runSlug, limit = 200 } = {}) {
  const where = [];
  const params = [];
  let i = 1;
  if (status) { where.push(`c.status = $${i++}`); params.push(status); }
  if (source) { where.push(`c.source = $${i++}`); params.push(source); }
  if (channel) { where.push(`c.channel = $${i++}`); params.push(channel); }
  if (runSlug) { where.push(`c.run_slug = $${i++}`); params.push(runSlug); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT c.*, l.status AS launch_status, l.error AS launch_error
       FROM creatives c
       LEFT JOIN launches l ON l.id = c.launch_id
       ${clause} ORDER BY c.created_at DESC LIMIT $${i}`,
    params
  );
  return rows;
}

async function getCreative(id) {
  const { rows } = await pool.query(`SELECT * FROM creatives WHERE id = $1`, [id]);
  return rows[0] || null;
}

// Partial update. JSONB fields are merged (||) so callers can patch one key;
// scalar fields are replaced when provided.
async function updateCreative(id, patch) {
  assertCreativeKeys(patch || {});
  const sets = [];
  const params = [id];
  let i = 2;
  for (const [k, v] of Object.entries(patch)) {
    if (!CREATIVE_COLS.includes(k)) continue;
    if (CREATIVE_JSON.has(k)) { sets.push(`${k} = COALESCE(${k}, '{}'::jsonb) || $${i}::jsonb`); params.push(JSON.stringify(v)); }
    else if (CREATIVE_JSON_SET.has(k)) { sets.push(`${k} = $${i}::jsonb`); params.push(v == null ? null : JSON.stringify(v)); } // replace, never merge
    else { sets.push(`${k} = $${i}`); params.push(v); }
    i++;
  }
  if (!sets.length) return getCreative(id);
  sets.push("updated_at = now()");
  const { rows } = await pool.query(
    `UPDATE creatives SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
    params
  );
  return rows[0] || null;
}

async function deleteCreative(id) {
  const { rowCount } = await pool.query(`DELETE FROM creatives WHERE id = $1`, [id]);
  return rowCount > 0;
}

// Recent creatives for the editor's ad-fatigue check — what have we already made
// (concept/angle/audience/copy/fingerprint) so a new one isn't a near-duplicate.
async function recentCreativesForFatigue(limit = 40) {
  const { rows } = await pool.query(
    `SELECT id, name, run_date, run_slug, audience, angle, copy, fingerprint, image_keys, image_key, status
       FROM creatives ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

// Diversity ledger — the design/message/target fingerprints of creatives shipped in
// the last `days` days. The creative generator HARD-gates design repeats (archetype ×
// format × layout × colors) and SOFT-scores message/audience repeats against this.
async function recentFingerprints(days = 30) {
  const { rows } = await pool.query(
    `SELECT id, name, run_date, run_slug, rank, status, fingerprint,
            audience->>'segment' AS audience_segment, angle->>'pain' AS angle_pain
       FROM creatives
      WHERE created_at >= now() - ($1 || ' days')::interval
        AND fingerprint IS NOT NULL
      ORDER BY created_at DESC`,
    [String(days)]
  );
  return rows;
}

// --- Reference library ("swipe file") ---------------------------------------
// External creative vocabulary: harvested competitor-adjacent / e-commerce ads +
// the marketer's own drops, structurally extracted and rated. This is the outside signal
// that keeps the creative generator's design vocabulary from collapsing into the house style.

const SOURCE_COLS = [
  "name", "domain", "category", "growth_stage", "stage_fit", "stage_verified_at",
  "stage_source_url", "libraries", "status", "weight", "video_first", "enabled",
  "notes", "last_harvested_at",
];
const SOURCE_JSON = new Set(["libraries"]);

async function upsertSource(fields) {
  const cols = [];
  const vals = [];
  const params = [];
  let i = 1;
  for (const col of SOURCE_COLS) {
    if (fields[col] === undefined) continue;
    cols.push(col);
    vals.push(SOURCE_JSON.has(col) ? `$${i}::jsonb` : `$${i}`);
    params.push(SOURCE_JSON.has(col) ? JSON.stringify(fields[col]) : fields[col]);
    i++;
  }
  // Re-scouting an existing brand refreshes its stage/library facts rather than
  // creating a duplicate row.
  const updates = cols.filter((c) => c !== "name").map((c) => `${c} = EXCLUDED.${c}`);
  updates.push("updated_at = now()");
  const { rows } = await pool.query(
    `INSERT INTO reference_sources (${cols.join(", ")}) VALUES (${vals.join(", ")})
     ON CONFLICT (lower(name)) DO UPDATE SET ${updates.join(", ")}
     RETURNING *`,
    params
  );
  return rows[0];
}

async function listSources({ status, category, enabled: en, limit = 300 } = {}) {
  const where = [];
  const params = [];
  let i = 1;
  if (status) { where.push(`status = $${i++}`); params.push(status); }
  if (category) { where.push(`category = $${i++}`); params.push(category); }
  if (en !== undefined) { where.push(`enabled = $${i++}`); params.push(en); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT * FROM reference_sources ${clause}
      ORDER BY weight DESC, stage_fit DESC NULLS LAST, name ASC LIMIT $${i}`,
    params
  );
  return rows;
}

async function updateSource(id, patch) {
  const sets = [];
  const params = [id];
  let i = 2;
  for (const [k, v] of Object.entries(patch)) {
    if (!SOURCE_COLS.includes(k)) continue;
    sets.push(SOURCE_JSON.has(k) ? `${k} = $${i}::jsonb` : `${k} = $${i}`);
    params.push(SOURCE_JSON.has(k) ? JSON.stringify(v) : v);
    i++;
  }
  if (!sets.length) return null;
  sets.push("updated_at = now()");
  const { rows } = await pool.query(
    `UPDATE reference_sources SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
    params
  );
  return rows[0] || null;
}

// Remove a brand from the pool entirely. Prefer status='retired' (keeps the
// history and the harvested refs); this is for junk rows.
async function deleteSource(id) {
  const { rowCount } = await pool.query(`DELETE FROM reference_sources WHERE id = $1`, [id]);
  return rowCount > 0;
}

// Enabled, non-retired sources that have not been harvested within `staleDays`.
// Weight-ordered so the scrappier, better-fit brands get harvested first when the
// weekly run caps its volume.
async function sourcesDueForHarvest({ staleDays = 7, limit = 40 } = {}) {
  const { rows } = await pool.query(
    `SELECT * FROM reference_sources
      WHERE enabled = true AND status IN ('active','downweighted')
        AND (last_harvested_at IS NULL
             OR last_harvested_at < now() - ($1 || ' days')::interval)
      ORDER BY weight DESC, stage_fit DESC NULLS LAST, last_harvested_at ASC NULLS FIRST
      LIMIT $2`,
    [String(staleDays), limit]
  );
  return rows;
}

const REF_COLS = [
  "source_id", "brand", "origin", "channel", "external_ad_id", "permalink",
  "media_type", "image_key", "video_key", "frame_keys", "duration_s", "ad_copy",
  "first_seen", "last_seen", "run_days", "extraction", "rating", "rating_note",
  "rated_at", "tags", "stage_at_harvest", "run_slug", "status", "meta",
];
// JSON fields on a reference always REPLACE wholesale — extraction is a complete
// structural fingerprint and frame_keys a complete list. Merging with `||` against
// null is exactly the bug that once corrupted creatives.image_keys.
const REF_JSON_SET = new Set(["frame_keys", "ad_copy", "extraction", "meta"]);

// Insert, or refresh an ad we have already seen. Re-encountering the same platform
// ad id means it is STILL RUNNING, so last_seen/run_days advance — that longevity
// is our best proxy for "this creative is working for them". Never clobbers a
// rating a person has already given.
async function upsertReference(fields) {
  const cols = [];
  const vals = [];
  const params = [];
  let i = 1;
  for (const col of REF_COLS) {
    if (fields[col] === undefined) continue;
    const isJson = REF_JSON_SET.has(col);
    cols.push(col);
    vals.push(isJson ? `$${i}::jsonb` : `$${i}`);
    params.push(isJson ? JSON.stringify(fields[col]) : fields[col]);
    i++;
  }
  if (!fields.external_ad_id) {
    const { rows } = await pool.query(
      `INSERT INTO ad_references (${cols.join(", ")}) VALUES (${vals.join(", ")}) RETURNING *`,
      params
    );
    return rows[0];
  }
  const { rows } = await pool.query(
    `INSERT INTO ad_references (${cols.join(", ")}) VALUES (${vals.join(", ")})
     ON CONFLICT (channel, external_ad_id) WHERE external_ad_id IS NOT NULL
     DO UPDATE SET last_seen  = COALESCE(EXCLUDED.last_seen, ad_references.last_seen),
                   run_days   = GREATEST(COALESCE(EXCLUDED.run_days, 0),
                                         COALESCE(ad_references.run_days, 0)),
                   updated_at = now()
     RETURNING *`,
    params
  );
  return rows[0];
}

async function listReferences({
  status, rating, unrated, channel, mediaType, origin, runSlug, category,
  sourceId, limit = 200,
} = {}) {
  const where = [];
  const params = [];
  let i = 1;
  if (status) { where.push(`r.status = $${i++}`); params.push(status); }
  if (rating) { where.push(`r.rating = $${i++}`); params.push(rating); }
  if (unrated) { where.push(`r.rating IS NULL`); }
  if (channel) { where.push(`r.channel = $${i++}`); params.push(channel); }
  if (mediaType) { where.push(`r.media_type = $${i++}`); params.push(mediaType); }
  if (origin) { where.push(`r.origin = $${i++}`); params.push(origin); }
  if (runSlug) { where.push(`r.run_slug = $${i++}`); params.push(runSlug); }
  if (sourceId) { where.push(`r.source_id = $${i++}`); params.push(sourceId); }
  if (category) { where.push(`s.category = $${i++}`); params.push(category); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT r.*, s.name AS source_name, s.category, s.growth_stage, s.stage_fit,
            s.video_first
       FROM ad_references r
       LEFT JOIN reference_sources s ON s.id = r.source_id
       ${clause} ORDER BY r.created_at DESC LIMIT $${i}`,
    params
  );
  return rows;
}

async function getReference(id) {
  const { rows } = await pool.query(
    `SELECT r.*, s.name AS source_name, s.category, s.growth_stage
       FROM ad_references r
       LEFT JOIN reference_sources s ON s.id = r.source_id
      WHERE r.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function updateReference(id, patch) {
  const sets = [];
  const params = [id];
  let i = 2;
  for (const [k, v] of Object.entries(patch)) {
    if (!REF_COLS.includes(k)) continue;
    if (REF_JSON_SET.has(k)) { sets.push(`${k} = $${i}::jsonb`); params.push(v == null ? null : JSON.stringify(v)); }
    else { sets.push(`${k} = $${i}`); params.push(v); }
    i++;
  }
  if (!sets.length) return getReference(id);
  sets.push("updated_at = now()");
  const { rows } = await pool.query(
    `UPDATE ad_references SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
    params
  );
  return rows[0] || null;
}

// The reviewer's verdict. `note` is the important half — the "why" is what makes a rating
// teachable, and rated-bad notes become the anti-pattern list.
// NB the ::text casts are load-bearing: $2 also appears inside `CASE WHEN $2 IS
// NULL`, which gives Postgres no type to infer from, and it errors with
// "could not determine data type of parameter $2" without them.
async function rateReference(id, { rating, note }) {
  const { rows } = await pool.query(
    `UPDATE ad_references
        SET rating      = $2::text,
            rating_note = COALESCE($3::text, rating_note),
            rated_at    = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END,
            status      = CASE WHEN $2::text IS NULL THEN 'new' ELSE 'rated' END,
            updated_at  = now()
      WHERE id = $1 RETURNING *`,
    [id, rating || null, note === undefined ? null : note]
  );
  return rows[0] || null;
}

async function rateCreative(id, { rating, note }) {
  const { rows } = await pool.query(
    `UPDATE creatives
        SET rating      = $2::text,
            rating_note = COALESCE($3::text, rating_note),
            rated_at    = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END,
            updated_at  = now()
      WHERE id = $1 RETURNING *`,
    [id, rating || null, note === undefined ? null : note]
  );
  return rows[0] || null;
}

async function deleteReference(id) {
  const { rowCount } = await pool.query(`DELETE FROM ad_references WHERE id = $1`, [id]);
  return rowCount > 0;
}

// The weekly review queue (an end-of-week task). ONE pass over
// both halves: the week's harvested references AND the creatives the creative generator made
// that week. Deliberately not a daily prompt — this is weekly by design.
async function reviewQueue({ days = 9 } = {}) {
  const refs = await pool.query(
    `SELECT r.*, s.name AS source_name, s.category, s.growth_stage
       FROM ad_references r
       LEFT JOIN reference_sources s ON s.id = r.source_id
      WHERE r.rating IS NULL AND r.status <> 'archived'
        AND r.created_at >= now() - ($1 || ' days')::interval
      ORDER BY r.created_at DESC LIMIT 120`,
    [String(days)]
  );
  const ours = await pool.query(
    `SELECT id, name, run_date, run_slug, rank, status, built, image_key, image_keys,
            fingerprint, audience, angle, copy, rating, rating_note
       FROM creatives
      WHERE rating IS NULL AND status <> 'archived'
        AND created_at >= now() - ($1 || ' days')::interval
      ORDER BY created_at DESC LIMIT 60`,
    [String(days)]
  );
  return { references: refs.rows, creatives: ours.rows };
}

// --- Vocabulary + style proposals -------------------------------------------

// Re-proposing an entry refreshes its spec/rationale. Status handling is
// deliberate: an entry a person REJECTED stays rejected (that decision stands, and the
// skill treats rejected rows as a do-not-ask list), but a RETIRED one revives so a
// stronger new reference can put it back in play. Without this the unique
// (kind, value) index would freeze a retired entry out of the vocabulary forever.
async function upsertProposal(fields) {
  const {
    kind, value, label, spec, rationale, reference_id: refId, auto, status,
  } = fields;
  const { rows } = await pool.query(
    `INSERT INTO style_proposals (kind, value, label, spec, rationale, reference_id, auto, status)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8)
     ON CONFLICT (kind, lower(value)) DO UPDATE
        SET label        = COALESCE(EXCLUDED.label, style_proposals.label),
            spec         = COALESCE(EXCLUDED.spec, style_proposals.spec),
            rationale    = COALESCE(EXCLUDED.rationale, style_proposals.rationale),
            reference_id = COALESCE(EXCLUDED.reference_id, style_proposals.reference_id),
            status       = CASE WHEN style_proposals.status = 'retired'
                                THEN EXCLUDED.status ELSE style_proposals.status END,
            decided_at   = CASE WHEN style_proposals.status = 'retired'
                                THEN NULL ELSE style_proposals.decided_at END
     RETURNING *`,
    [
      kind, value, label || null, spec ? JSON.stringify(spec) : null,
      rationale || null, refId || null, Boolean(auto), status || "pending",
    ]
  );
  return rows[0];
}

async function deleteProposal(id) {
  const { rowCount } = await pool.query(`DELETE FROM style_proposals WHERE id = $1`, [id]);
  return rowCount > 0;
}

async function listProposals({ status, kind, limit = 300 } = {}) {
  const where = [];
  const params = [];
  let i = 1;
  if (status) { where.push(`status = $${i++}`); params.push(status); }
  if (kind) { where.push(`kind = $${i++}`); params.push(kind); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT * FROM style_proposals ${clause}
      ORDER BY status ASC, created_at DESC LIMIT $${i}`,
    params
  );
  return rows;
}

async function decideProposal(id, status) {
  const { rows } = await pool.query(
    `UPDATE style_proposals SET status = $2, decided_at = now() WHERE id = $1 RETURNING *`,
    [id, status]
  );
  return rows[0] || null;
}

async function bumpProposalUse(kind, value) {
  await pool.query(
    `UPDATE style_proposals SET used_count = used_count + 1
      WHERE kind = $1 AND lower(value) = lower($2)`,
    [kind, value]
  );
}

// THE endpoint the creative generator reads. Returns the live sanctioned vocabulary
// grouped by kind, plus the rated-good references that justify it and the
// anti-patterns a reviewer has rejected. Because this grows, the editor's collision gate
// stops being a corner-painting exercise.
async function vocabulary({ days = 120 } = {}) {
  const approved = await pool.query(
    `SELECT kind, value, label, spec, rationale, reference_id, used_count, auto
       FROM style_proposals WHERE status = 'approved'
      ORDER BY used_count ASC, created_at DESC`
  );
  const byKind = {};
  for (const row of approved.rows) {
    (byKind[row.kind] = byKind[row.kind] || []).push(row);
  }
  const pending = await pool.query(
    `SELECT kind, value, label, rationale FROM style_proposals WHERE status = 'pending'
      ORDER BY created_at DESC`
  );
  // Rated-good references: the transferable inspiration pool. Bold/swing runs also
  // receive these as composition references (image, structure only).
  const good = await pool.query(
    `SELECT r.id, r.brand, r.channel, r.media_type, r.image_key, r.frame_keys,
            r.permalink, r.run_days, r.extraction, r.rating_note, r.tags,
            s.category, s.growth_stage
       FROM ad_references r
       LEFT JOIN reference_sources s ON s.id = r.source_id
      WHERE r.rating = 'good'
        AND r.created_at >= now() - ($1 || ' days')::interval
      ORDER BY r.rated_at DESC LIMIT 60`,
    [String(days)]
  );
  // Anti-patterns: what the reviewer rejected and WHY — from both external refs and our own
  // creatives. Previously this signal existed only in conversation.
  const badRefs = await pool.query(
    `SELECT id, brand, rating_note, extraction FROM ad_references
      WHERE rating = 'bad' AND rating_note IS NOT NULL ORDER BY rated_at DESC LIMIT 40`
  );
  const badOurs = await pool.query(
    `SELECT id, name, rating_note, fingerprint FROM creatives
      WHERE rating = 'bad' AND rating_note IS NOT NULL ORDER BY rated_at DESC LIMIT 40`
  );
  const goodOurs = await pool.query(
    `SELECT id, name, rating_note, fingerprint FROM creatives
      WHERE rating = 'good' ORDER BY rated_at DESC LIMIT 40`
  );
  return {
    sanctioned: byKind,
    pending: pending.rows,
    goodReferences: good.rows,
    antiPatterns: { references: badRefs.rows, ourCreatives: badOurs.rows },
    approvedOurCreatives: goodOurs.rows,
  };
}

// --- Entropy metric ----------------------------------------------------------
// Makes sameness a reviewer would catch by eye MEASURABLE before it ships.
// Reports per-axis distinct coverage over the recent ledger: a low distinct count
// on an axis is exactly the "three greens, still samey" failure.
async function creativeEntropy({ days = 90 } = {}) {
  const rows = await recentFingerprints(days);
  const AXES = [
    "archetype", "format", "layout", "bgColor", "accentColor", "typeface",
    "typeTreatment", "ctaStyle", "ctaColor", "theme",
  ];
  const axes = {};
  for (const axis of AXES) {
    const counts = {};
    for (const r of rows) {
      const v = r.fingerprint && r.fingerprint[axis];
      if (!v) continue;
      counts[v] = (counts[v] || 0) + 1;
    }
    const values = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const total = values.reduce((s, [, n]) => s + n, 0);
    axes[axis] = {
      distinct: values.length,
      total,
      // Share held by the single most-used value. High = that axis has collapsed.
      topShare: total ? Number((values[0][1] / total).toFixed(2)) : null,
      topValue: total ? values[0][0] : null,
      distribution: Object.fromEntries(values),
    };
  }
  const signatures = new Set(
    rows
      .filter((r) => r.fingerprint)
      .map((r) =>
        ["archetype", "format", "layout", "bgColor", "accentColor", "typeface"]
          .map((k) => r.fingerprint[k] || "-")
          .join("|")
      )
  );
  // Axes where one value owns >=50% of the set — the ones actively driving fatigue.
  const collapsing = Object.entries(axes)
    .filter(([, a]) => a.total >= 4 && a.topShare >= 0.5)
    .map(([k, a]) => ({ axis: k, topValue: a.topValue, share: a.topShare }));
  return {
    days,
    creatives: rows.length,
    distinctDesignSignatures: signatures.size,
    axes,
    collapsing,
  };
}

// ===========================================================================
// PAUSE ENGINE audit trail (schema in migrate.js).
//
// Decisions are keyed on the Meta AD ID, not a launches.id — the engine retires
// ads this app never launched, so most of them have no launch row at all.
// ===========================================================================

async function startPauseRun({ trigger, mode, config }) {
  const { rows } = await pool.query(
    `INSERT INTO pause_runs (trigger, mode, config) VALUES ($1, $2, $3) RETURNING *`,
    [trigger || "cron", mode || "dry-run", config || null]
  );
  return rows[0];
}

async function finishPauseRun(id, { mode, totals, executed, failed, skipped, error, digestSent }) {
  const { rows } = await pool.query(
    `UPDATE pause_runs
        SET finished_at = now(),
            mode        = COALESCE($2, mode),
            totals      = COALESCE($3, totals),
            executed    = COALESCE($4, executed),
            failed      = COALESCE($5, failed),
            skipped     = COALESCE($6, skipped),
            error       = $7,
            digest_sent = COALESCE($8, digest_sent)
      WHERE id = $1
      RETURNING *`,
    [id, mode || null, totals || null, executed ?? null, failed ?? null,
     skipped ?? null, error || null, digestSent ?? null]
  );
  return rows[0] || null;
}

async function recordPauseDecisions(runId, decisions) {
  if (!decisions.length) return 0;
  // One multi-row INSERT: a sweep writes up to maxPausesPerRun rows and the audit
  // trail should land atomically with the run, not row-by-row as pauses happen.
  const cols = 14;
  const values = [];
  const params = [];
  decisions.forEach((d, i) => {
    const b = i * cols;
    values.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13},$${b + 14})`);
    params.push(
      runId, d.adId, d.adName || null, d.adSetId || null, d.adSetName || null,
      d.rule, d.reason, d.metrics || null, d.spend14 ?? null, d.conversions ?? null,
      d.action || "pause", Boolean(d.executed), d.dryRun !== false, d.skipped || null
    );
  });
  const { rowCount } = await pool.query(
    `INSERT INTO pause_decisions
       (run_id, ad_id, ad_name, ad_set_id, ad_set_name, rule, reason, metrics,
        spend_14d, conversions, action, executed, dry_run, skipped)
     VALUES ${values.join(",")}`,
    params
  );
  return rowCount;
}

async function listPauseRuns(limit = 30) {
  const { rows } = await pool.query(
    `SELECT * FROM pause_runs ORDER BY started_at DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

// The pause history table in the dashboard: what got retired, why, and whether a
// human has since put it back.
async function listPauseDecisions({ runId, adId, limit = 200 } = {}) {
  if (runId) {
    const { rows } = await pool.query(
      `SELECT * FROM pause_decisions WHERE run_id = $1 ORDER BY id LIMIT $2`,
      [runId, limit]
    );
    return rows;
  }
  if (adId) {
    const { rows } = await pool.query(
      `SELECT * FROM pause_decisions WHERE ad_id = $1 ORDER BY at DESC LIMIT $2`,
      [String(adId), limit]
    );
    return rows;
  }
  const { rows } = await pool.query(
    `SELECT * FROM pause_decisions WHERE executed = true ORDER BY at DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

// Ads this engine has already paused and nobody has put back.
//
// WHY THE ENGINE NEEDS THIS: the roster comes from the warehouse's `ad_history`,
// which can lag Meta by DAYS. So an ad
// paused this morning still reads ACTIVE to the next sweep and gets re-proposed.
// The live-status pre-flight in pauser.run() stops it being re-paused, but the
// stale candidate still consumes a slot in the per-run budget — and at 10/run a
// day's whole allowance can go on ads that are already off. Excluding them up
// front is the difference between a sweep that works and one that spins.
//
// `resumed_at IS NULL` is the release valve: resume an ad in the dashboard and it
// becomes a candidate again, which is correct — a human putting it back is a
// decision the engine should be allowed to revisit if the ad degrades later.
async function pausedAdIds() {
  const { rows } = await pool.query(
    `SELECT DISTINCT ad_id
       FROM pause_decisions
      WHERE action = 'pause' AND executed = true AND resumed_at IS NULL`
  );
  return rows.map((r) => String(r.ad_id));
}

// Stamp every open decision for an ad as resumed. A human overriding the engine
// is the single most valuable signal for recalibration, so it is recorded rather
// than just reverting the state on Meta.
async function markPauseResumed(adId, actor) {
  const { rowCount } = await pool.query(
    `UPDATE pause_decisions
        SET resumed_at = now(), resumed_by = $2
      WHERE ad_id = $1 AND action = 'pause' AND resumed_at IS NULL`,
    [String(adId), actor || "web"]
  );
  return rowCount;
}

module.exports = {
  enabled,
  startPauseRun,
  finishPauseRun,
  recordPauseDecisions,
  pausedAdIds,
  listPauseRuns,
  listPauseDecisions,
  markPauseResumed,
  createCreative,
  rateCreative,
  upsertSource,
  listSources,
  updateSource,
  deleteSource,
  sourcesDueForHarvest,
  upsertReference,
  listReferences,
  getReference,
  updateReference,
  rateReference,
  deleteReference,
  reviewQueue,
  upsertProposal,
  listProposals,
  decideProposal,
  deleteProposal,
  bumpProposalUse,
  vocabulary,
  creativeEntropy,
  listCreatives,
  getCreative,
  updateCreative,
  deleteCreative,
  recentCreativesForFatigue,
  recentFingerprints,
  createLaunch,
  listLaunches,
  listLaunched,
  createRevision,
  createRetry,
  setResults,
  markSuperseded,
  getLaunch,
  updateLaunch,
  claimLaunch,
  addEvent,
  patchPackage,
  deleteLaunch,
  pool,
};
