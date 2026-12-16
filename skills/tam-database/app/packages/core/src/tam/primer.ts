// Primer API client (optional): keeps a Primer audience fed from a TAM ad play, once a day.
//
// Contract: github.com/sayprimer/skills-marketplace → plugins/primer-targeting/skills/audience-refiner/
// reference/api-contract.md (generated from Primer's server schemas; trust it over the help-center pages).
//   POST /ingest/companies?dataset=NAME    upsert by `id`; records you don't resend STAY (no delete), and any field
//                                          omitted on a resent id is cleared. 600 req/min, 50k records / 10 MB.
//   GET  /audiences?name=…, /audiences/:id status, isLive, counts, last ad-platform sync (audience key, 120 req/min)
//   GET  /imported-datasets                 dataset status, mappingTable, record counts, active audiences
// Base URL: primer-platform.api.sayprimer.com (api.sayprimer.com in the old docs has no A record).
//
// This module only ingests and reads. It never creates, reshapes, runs or archives an audience: archiving is an
// irreversible ad-platform clawback, and a run is an outbound push a marketer makes in the Primer UI. Primer's dynamic
// audiences rebuild by themselves daily once an audience has run, which is what carries our daily push to Meta.

import { z } from "zod";
import { envSlice } from "../config";

const primerEnv = z.object({
  PRIMER_API_KEY: z.string().trim().optional(), //        audience endpoints (and ingest, unless the next one is set)
  PRIMER_INGEST_API_KEY: z.string().trim().optional(), // optional separate ingest key (Primer's README: falls back to PRIMER_API_KEY)
  PRIMER_BASE_URL: z.string().trim().url().optional(),
});
const env = () => envSlice(primerEnv);
export const primerBase = () => (env().PRIMER_BASE_URL || "https://primer-platform.api.sayprimer.com").replace(/\/+$/, "");
const MAX_BATCH = 5000;

export interface PrimerCompany {
  id: string;
  company_name?: string;
  company_domain?: string;
  linkedin_url?: string;
  country?: string;
  state?: string;
  city?: string;
}

export class PrimerError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function primerKey(): string | null {
  return env().PRIMER_API_KEY || null;
}

export function primerIngestKey(): string | null {
  return env().PRIMER_INGEST_API_KEY || env().PRIMER_API_KEY || null;
}

async function call(method: "GET" | "POST", path: string, key: string, body?: unknown): Promise<unknown> {
  const res = await fetch(primerBase() + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok) throw new PrimerError(res.status, `Primer ${method} ${path.split("?")[0]} → HTTP ${res.status}: ${text.split(key).join("[key]").slice(0, 300)}`);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** Upsert company records into a named dataset. Returns how many Primer accepted. */
export async function ingestCompanies(key: string, dataset: string, records: PrimerCompany[]): Promise<number> {
  let accepted = 0;
  for (let i = 0; i < records.length; i += MAX_BATCH) {
    const batch = records.slice(i, i + MAX_BATCH);
    const r = (await call("POST", `/ingest/companies?dataset=${encodeURIComponent(dataset)}`, key, { records: batch })) as { accepted?: number } | null;
    accepted += typeof r?.accepted === "number" ? r.accepted : batch.length;
  }
  return accepted;
}

export interface PrimerAudience {
  id: string;
  name: string;
  status?: string;
  subStatus?: string;
  isLive?: boolean;
  isArchived?: boolean;
  entity_type?: string;
  destinations?: Record<string, boolean> | string[];
  syncedDestinations?: unknown;
  companies?: unknown;
  people?: unknown;
  lastAdPlatformSync?: string | null;
  lastUpdatedAt?: string | null;
  hasError?: boolean;
  errors?: unknown;
  shape?: unknown;
}

export async function findAudiences(key: string, name: string): Promise<PrimerAudience[]> {
  const r = (await call("GET", `/audiences?limit=50&name=${encodeURIComponent(name)}`, key)) as { audiences?: PrimerAudience[] } | null;
  return r?.audiences ?? [];
}

export async function getAudience(key: string, id: string): Promise<PrimerAudience> {
  return (await call("GET", `/audiences/${encodeURIComponent(id)}`, key)) as PrimerAudience;
}

export interface PrimerDataset {
  id: string;
  name: string;
  entityType?: string;
  status?: string;
  mappingTable?: string | null;
  inputCount?: number;
  validCount?: number;
  invalidCount?: number;
  stats?: unknown;
  syncedAt?: string | null;
  createdAt?: string;
  activeAudiences?: number;
  origin?: string;
}

export async function listDatasets(key: string): Promise<PrimerDataset[]> {
  const out: PrimerDataset[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = (await call("GET", `/imported-datasets?limit=100&offset=${offset}`, key)) as PrimerDataset[] | null;
    if (!Array.isArray(page) || page.length === 0) break;
    out.push(...page);
    if (page.length < 100) break;
  }
  return out;
}

/** True when a dataset row belongs to the logical dataset name we push to (Primer may decorate the display name). */
export function datasetMatches(d: PrimerDataset, name: string): boolean {
  const n = (d.name ?? "").toLowerCase();
  return n === name.toLowerCase() || n.startsWith(name.toLowerCase() + ".") || n.startsWith(name.toLowerCase() + "_20");
}

/** A number out of Primer's counts, which come back either as a number or as {count|total|size}. */
export function primerCount(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (v && typeof v === "object") {
    for (const k of ["count", "total", "size", "matched", "value"]) {
      const x = (v as Record<string, unknown>)[k];
      if (typeof x === "number") return x;
    }
  }
  return null;
}
