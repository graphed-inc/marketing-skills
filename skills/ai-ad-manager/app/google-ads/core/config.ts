import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";

// Shim for the google-ads kit, which expects the Graphed scaffold's
// packages/core/src/config.ts. This app is not a scaffold project, so the
// two helpers the kit uses live here.

/** Parse just the env vars a module needs; throws with the missing names. */
export function envSlice<T extends z.ZodTypeAny>(schema: T): z.infer<T> {
  return schema.parse(process.env);
}

/** Repo root — clients/google-ads/ config paths resolve against it. */
export function projectRoot(): string {
  if (process.env.GOOGLE_ADS_PROJECT_ROOT) return process.env.GOOGLE_ADS_PROJECT_ROOT;
  // google-ads/ is an ESM scope (google-ads/package.json), so import.meta.url is
  // always this file: <repo>/google-ads/core/config.ts → up two = <repo>.
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}
