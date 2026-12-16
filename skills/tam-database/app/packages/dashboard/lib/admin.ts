import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import { envSlice } from "@app/core";

// Admin pages sit behind the Graphed gateway AND an admin key (secret ADMIN_KEY).
// The cookie never holds the key: it holds "<issued-at ms>.<HMAC-SHA256(issued-at)>", signed with a key derived from
// ADMIN_KEY. The server checks the signature and the age (ADMIN_SESSION_MS), so a stolen cookie stops working after
// 12 hours whatever the browser keeps, and rotating ADMIN_KEY signs everyone out.
const adminEnv = z.object({ ADMIN_KEY: z.string().min(16).optional() });
export const ADMIN_COOKIE = "tam_admin";
export const ADMIN_SESSION_MS = 12 * 3600 * 1000;

function signingKey(): Buffer | null {
  const { ADMIN_KEY } = envSlice(adminEnv);
  return ADMIN_KEY ? createHash("sha256").update(`tam-admin-cookie:${ADMIN_KEY}`).digest() : null;
}

/** True when ADMIN_KEY is set for this service. */
export function adminConfigured(): boolean {
  return signingKey() !== null;
}

function sign(key: Buffer, issuedAt: string): string {
  return createHmac("sha256", key).update(`tam-admin:${issuedAt}`).digest("base64url");
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A fresh signed session value for the admin cookie, or null when ADMIN_KEY is unset. */
export function newAdminSession(now = Date.now()): string | null {
  const key = signingKey();
  if (!key) return null;
  const issuedAt = String(now);
  return `${issuedAt}.${sign(key, issuedAt)}`;
}

/** Checks a cookie value: well formed, signed with the current key, issued in the last 12 hours. */
export function verifyAdminSession(value: string | undefined, now = Date.now()): boolean {
  const key = signingKey();
  if (!key || !value) return false;
  const m = /^(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m) return false;
  if (!sameBytes(Buffer.from(m[2]), Buffer.from(sign(key, m[1])))) return false;
  const age = now - Number(m[1]);
  return age >= -60_000 && age <= ADMIN_SESSION_MS;
}

export function isAdmin(): boolean {
  return verifyAdminSession(cookies().get(ADMIN_COOKIE)?.value);
}

/** Constant-time check of a typed key against ADMIN_KEY (both hashed first, so lengths never leak). */
export function checkAdminKey(input: string): boolean {
  const { ADMIN_KEY } = envSlice(adminEnv);
  if (!ADMIN_KEY) return false;
  const h = (s: string) => createHash("sha256").update(`tam-admin:${s}`).digest();
  return sameBytes(h(input), h(ADMIN_KEY));
}

// Login throttle: at most LOGIN_MAX_TRIES attempts per LOGIN_WINDOW_MS for the whole process (the gateway sends no
// trustworthy client identity, so the bucket is global). In memory: it resets on restart and is per instance.
const LOGIN_MAX_TRIES = 10;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const attempts: number[] = [];

/** Records a login attempt; false when the window is already full (the attempt is refused before the key is checked). */
export function takeLoginAttempt(now = Date.now()): boolean {
  while (attempts.length && attempts[0] <= now - LOGIN_WINDOW_MS) attempts.shift();
  if (attempts.length >= LOGIN_MAX_TRIES) return false;
  attempts.push(now);
  return true;
}
