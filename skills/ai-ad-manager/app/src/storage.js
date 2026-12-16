"use strict";

// storage.js — Graphed project object storage (S3-compatible).
//
// Replaces the old catbox hack (a third-party public image host we used because
// the cloud service couldn't hold files). Now creatives live in THIS project's
// own storage namespace. Credentials are AUTO-INJECTED by the hosted runtime and
// by `graphed dev run` — never declared in graphed.yaml, never set as secrets:
//   GRAPHED_STORAGE_ENDPOINT       public S3-compatible gateway (safe for presigned URLs)
//   GRAPHED_STORAGE_BUCKET         bucket alias (usually "project")
//   GRAPHED_STORAGE_ACCESS_KEY_ID  SigV4 key id
//   GRAPHED_STORAGE_SECRET_ACCESS_KEY  SigV4 secret
//
// KEY DESIGN CHOICE: we persist the durable object KEY on the launch record and
// mint a fresh presigned URL server-side right before it's needed. Presigned URLs
// expire in ≤1h, but a launch can be approved days later — so we NEVER store a URL,
// only the key, and resolve it at push time. There is no ListObjects in this store,
// so the app must remember its keys (they ride in the launch package JSONB).

const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const ENDPOINT = process.env.GRAPHED_STORAGE_ENDPOINT;
const BUCKET = process.env.GRAPHED_STORAGE_BUCKET;
const ACCESS_KEY_ID = process.env.GRAPHED_STORAGE_ACCESS_KEY_ID;
const SECRET_ACCESS_KEY = process.env.GRAPHED_STORAGE_SECRET_ACCESS_KEY;

// Presigned URLs live at most an hour; keep ours short since they're minted right
// before use (a stage-time PUT, or a push-time GET consumed within seconds).
const DEFAULT_EXPIRES = 15 * 60; // 15 minutes

// True only when the runtime injected the storage env (hosted service / graphed
// dev run). Locally-plain `node` has none of it → callers degrade gracefully.
function configured() {
  return Boolean(ENDPOINT && BUCKET && ACCESS_KEY_ID && SECRET_ACCESS_KEY);
}

let _client = null;
function client() {
  if (!configured()) {
    throw new Error(
      "object storage not configured (GRAPHED_STORAGE_* missing) — run in the hosted service or via `graphed dev run`"
    );
  }
  if (!_client) {
    _client = new S3Client({
      region: "us-west-2",
      endpoint: ENDPOINT,
      forcePathStyle: true, // required for the path-style storage gateway
      credentials: { accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY },
    });
  }
  return _client;
}

// Build a namespaced, collision-resistant object key. Callers pass a human hint
// (ad name + size); we prefix a folder + a timestamp/random token. Sanitized so
// the key is always URL/path safe.
function keyFor({ prefix = "creatives", name = "creative", size = "", ext = "png" } = {}) {
  const clean = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "")
      .slice(0, 60);
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const parts = [clean(name), clean(size)].filter(Boolean).join("-");
  return `${prefix}/${token}-${parts || "creative"}.${ext.replace(/[^a-z0-9]/gi, "")}`;
}

// Presigned PUT URL — hand this to a client (local stage script / browser) so it
// can upload bytes directly to storage WITHOUT ever seeing our credentials.
async function presignPut(key, contentType = "application/octet-stream", expiresIn = DEFAULT_EXPIRES) {
  return getSignedUrl(
    client(),
    new PutObjectCommand({ Bucket: BUCKET, Key: key, ContentType: contentType }),
    { expiresIn }
  );
}

// Presigned GET URL — minted at push time so Meta can fetch the bytes once
// (we upload them to /adimages for a durable image_hash immediately after).
async function presignGet(key, expiresIn = DEFAULT_EXPIRES) {
  return getSignedUrl(client(), new GetObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn });
}

// Server-side write (used by the creative generator, which runs inside the
// hosted runtime with creds already injected). Body: Buffer | Uint8Array | string.
async function putObject(key, body, contentType = "application/octet-stream") {
  await client().send(
    new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body, ContentType: contentType })
  );
  return key;
}

// Server-side read → Buffer.
async function getObjectBuffer(key) {
  const out = await client().send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  return Buffer.from(await out.Body.transformToByteArray());
}

async function deleteObject(key) {
  await client().send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

async function headObject(key) {
  return client().send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
}

module.exports = {
  configured,
  keyFor,
  presignPut,
  presignGet,
  putObject,
  getObjectBuffer,
  deleteObject,
  headObject,
};
