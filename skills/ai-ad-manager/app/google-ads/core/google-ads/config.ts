import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { envSlice, projectRoot } from "../config";
import { createRequire } from "node:module";
import {
  parseClientConfig,
  type ClientConfig,
  type LoadedClientConfig,
} from "./types";

const configPathSchema = z.object({
  GOOGLE_ADS_CONFIG_PATH: z
    .string()
    .default("clients/google-ads/client.config.json"),
});


const llmEnvSchema = z.object({
  OPENROUTER_MODEL: z.string().default("anthropic/claude-sonnet-5"),
});

/**
 * Client config only — no Ads secrets. The dashboard should use this so
 * it boots when GOOGLE_ADS_SA_KEY_JSON is unset.
 */
export function loadClientConfig(configPath?: string): LoadedClientConfig {
  const env = envSlice(configPathSchema);
  const resolved = resolve(
    projectRoot(),
    configPath ?? env.GOOGLE_ADS_CONFIG_PATH,
  );
  const raw: unknown = JSON.parse(readFileSync(resolved, "utf8"));
  return parseClientConfig(raw);
}

export function warehouseSchema(client?: ClientConfig): string | null {
  const schema = (client ?? loadClientConfig()).metrics.googleAdsSchema.trim();
  return schema === "" ? null : schema;
}

/**
 * Ads credentials are the ad manager's existing
 * GOOGLE_ADS_* secrets (see src/google.js), not GOOGLE_ADS_SA_KEY_JSON.
 * Null when they are not injected — write tools then refuse with
 * `ads_credentials_missing` and read tools stay warehouse-only.
 */
// Load the Graphed connection choice from Postgres so adsCredentials() sees it in a fresh process.
export async function adsReady(): Promise<void> {
  const requireCjs = createRequire(import.meta.url);
  const google = requireCjs("../../../src/google.js") as { ready: () => Promise<unknown> };
  await google.ready();
}

export function adsCredentials(): { mode: string } | null {
  const requireCjs = createRequire(import.meta.url);
  const google = requireCjs("../../../src/google.js") as {
    configured: () => boolean;
    transport: () => string | null;
  };
  // configured() covers both transports: a Graphed Google Ads connection, or the service's own keys
  // (developer token + service account / OAuth). Call google.ready() first in a fresh process.
  if (!google.configured()) return null;
  return { mode: google.transport() === "connection" ? "graphed_connection" : "google_connector" };
}

export function relevanceModel(): string {
  return envSlice(llmEnvSchema).OPENROUTER_MODEL;
}
