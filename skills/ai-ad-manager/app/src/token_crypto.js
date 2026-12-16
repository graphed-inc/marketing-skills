"use strict";

// token_crypto.js — AES-256-GCM for OAuth tokens kept in Postgres (reddit_oauth).
//
// Key: the optional secret TOKEN_KEY (any long random string, e.g. the output of
// `openssl rand -hex 32`), stretched to 32 bytes with SHA-256. Without it the app
// refuses to STORE a token. Stored form: "enc:v1:<iv>:<tag>:<ciphertext>" (base64url).
// A value without the prefix is a legacy plaintext row: decrypt() passes it through
// so the caller can re-save it encrypted once.

const crypto = require("crypto");

const PREFIX = "enc:v1:";

function key() {
  const raw = String(process.env.TOKEN_KEY || "").trim();
  if (!raw) return null;
  return crypto.createHash("sha256").update(`ai-ad-manager/token-key/v1:${raw}`).digest();
}

function keyConfigured() {
  return key() !== null;
}

const NO_KEY =
  "TOKEN_KEY is not set. Set a long random secret (e.g. `openssl rand -hex 32`) with " +
  "`graphed secrets set TOKEN_KEY`, add it to the web service env in graphed.yaml, and redeploy.";

function isEncrypted(v) {
  return typeof v === "string" && v.startsWith(PREFIX);
}

// `context` is bound in as associated data, so a token copied into another
// column or table will not decrypt there.
function encrypt(plain, context = "") {
  if (plain == null) return null;
  const k = key();
  if (!k) throw new Error(NO_KEY);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", k, iv);
  c.setAAD(Buffer.from(String(context)));
  const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
  return PREFIX + [iv, c.getAuthTag(), ct].map((b) => b.toString("base64url")).join(":");
}

function decrypt(stored, context = "") {
  if (stored == null) return null;
  if (!isEncrypted(stored)) return String(stored); // legacy plaintext row
  const k = key();
  if (!k) throw new Error(NO_KEY);
  const [iv, tag, ct] = stored.slice(PREFIX.length).split(":").map((s) => Buffer.from(s || "", "base64url"));
  if (iv.length !== 12 || tag.length !== 16) throw new Error("stored token is malformed");
  const d = crypto.createDecipheriv("aes-256-gcm", k, iv);
  d.setAAD(Buffer.from(String(context)));
  d.setAuthTag(tag);
  try {
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch {
    throw new Error("stored token does not decrypt with this TOKEN_KEY (was the key changed?) — reconnect");
  }
}

module.exports = { encrypt, decrypt, isEncrypted, keyConfigured, NO_KEY };
