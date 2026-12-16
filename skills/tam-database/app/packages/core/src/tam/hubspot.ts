import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Graphed } from "@graphed-inc/sdk";
import { projectRoot } from "../config";

// The HubSpot CRM in the Graphed warehouse. The schema name comes from
// clients/hubspot.json, so the app runs on any account's HubSpot connector.
//
// HubSpot portals differ: custom properties (competitor_used, closed_lost_reason,
// …) exist in one portal and not in another. Every query that reads an optional
// field goes through hf(table, column, alias), which returns the column when the
// portal has it and NULL when it does not, so the same SQL runs everywhere.

type SignupField = { property?: string; label?: string };
type HubspotConfig = {
  schema: string;
  portal_id?: string;
  signup_form_id?: string;
  min_companies?: number;
  lifecycle_stages?: Record<string, string[]>;
  signup_fields?: { score?: SignupField; flag?: SignupField; integration?: SignupField };
  fields?: Partial<Record<CustomField, string>>;
  sales_pipeline_label?: string;
  call_notes?: { host?: string; exclude_markers?: string[] };
};

/**
 * Portal-specific (custom) HubSpot properties the app reads, by role. clients/hubspot.json `fields` maps each role
 * to the warehouse column (property_<name>); "" turns a role off. A configured column the portal does not have
 * reads as NULL through hf(), so every default below is safe.
 */
export const CUSTOM_FIELD_DEFAULTS = {
  missing_integration: "property_missing_integration", //   deal: integration the prospect asked for (free text)
  how_heard: "property_how_did_you_hear", //                   deal: how they heard / call context summary (free text)
  contact_how_heard: "property_how_did_you_hear", //           contact: same, on the contact
  competition: "property_competition", //                      deal: competitors in play (free text)
  identify_pain: "property_pain_points", //                    deal: pain the rep wrote down (free text)
  closed_lost_reason: "property_closed_lost_reason", //        deal: the rep's lost-reason note (free text)
  lost_reason_picklist: "property_lost_reason", //             deal: lost-reason picklist (call-taxonomy.ts PICKLIST_REASON)
  competitor_used: "property_competitor_used", //              deal: competitor they went with
  contact_competitor_used: "property_competitor_used", //      contact: tool they use today
  competitor_renewal_date: "property_competitor_renewal_date", // deal: when their competitor contract renews
  business_segment: "property_business_segment", //            company: segment (ecommerce / saas / …)
  parent_industry: "", //                                      company: a second industry field from an enrichment vendor
  enrich_status: "property_enrich_status", //                  company: vendor enrichment status ("Enriched" = trusted firmographics)
} as const;
export type CustomField = keyof typeof CUSTOM_FIELD_DEFAULTS;

/** The schema name used while clients/hubspot.json has no schema yet. */
export const NOT_CONFIGURED = "hubspot_not_configured";

let config: HubspotConfig | null = null;
function readConfig(): HubspotConfig {
  if (config) return config;
  const raw = JSON.parse(readFileSync(join(projectRoot(), "clients", "hubspot.json"), "utf8")) as HubspotConfig;
  // An empty schema (fresh install, config not filled yet) loads as a name no warehouse has, so modules can be
  // imported and the CRM sync fails with a clear "not configured" error instead of the app crashing on start.
  if (!raw.schema) raw.schema = NOT_CONFIGURED;
  if (!/^[a-z][a-z0-9_]*$/.test(raw.schema)) throw new Error("clients/hubspot.json: schema must be a plain SQL name");
  config = raw;
  return config;
}

/** The HubSpot schema name, e.g. hubspot_ab12cd. */
export function hubspotSchema(): string {
  return readConfig().schema;
}

/** The HubSpot form id whose submissions count as product signups ("" = none). */
export function signupFormId(): string {
  const id = String(readConfig().signup_form_id || "");
  return /^[A-Za-z0-9-]*$/.test(id) ? id : "";
}

/**
 * HubSpot contact properties the product writes for a signup (clients/hubspot.json signup_fields): a number
 * (score), a yes/no (flag) and the integration they connected. Each is optional: unset = not read.
 * Returns the warehouse column (property_<name>) and a label for the UI.
 */
export function signupField(kind: "score" | "flag" | "integration"): { column: string | null; label: string } {
  const f = readConfig().signup_fields?.[kind] ?? {};
  const prop = String(f.property ?? "").trim().replace(/^property_/, "");
  const fallback = { score: "Product score", flag: "Product flag", integration: "Connected integration" }[kind];
  return { column: /^[a-z0-9_]+$/.test(prop) ? `property_${prop}` : null, label: String(f.label ?? "").trim() || fallback };
}

/** Link to a HubSpot company record, or null when clients/hubspot.json has no portal_id. */
export function hubspotRecordUrl(companyId: string | null | undefined): string | null {
  const portal = String(readConfig().portal_id ?? "").trim();
  if (!companyId || !/^\d+$/.test(portal)) return null;
  return `https://app.hubspot.com/contacts/${portal}/record/0-2/${encodeURIComponent(companyId)}`;
}

/** A sync that reads fewer HubSpot companies than this is treated as an outage. */
export function minCompanies(): number {
  const n = Number(readConfig().min_companies);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/** Portal-specific lifecyclestage values per app stage (clients/hubspot.json). */
export function lifecycleStageOverrides(): Record<string, string[]> {
  const m = readConfig().lifecycle_stages ?? {};
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, (Array.isArray(v) ? v : [v]).map(String)]));
}

/** The warehouse column for a custom-property role, or null when the role is turned off ("" in clients/hubspot.json). */
export function customField(role: CustomField): string | null {
  const raw = readConfig().fields?.[role];
  const col = String(raw ?? CUSTOM_FIELD_DEFAULTS[role]).trim();
  if (!col) return null;
  const name = col.startsWith("property_") ? col : `property_${col}`;
  if (!/^property_[a-z0-9_]+$/.test(name)) throw new Error(`clients/hubspot.json: fields.${role} must be a plain HubSpot property name`);
  return name;
}

/** hf() for a custom-property role: the column (with alias) when configured and present, else NULL. */
export function hcf(table: string, role: CustomField, alias = ""): string {
  const col = customField(role);
  return col ? hf(table, col, alias) : "NULL";
}

/** Deal pipeline label that lost-deal reads are limited to ("" = every pipeline). */
export function salesPipelineLabel(): string {
  const label = String(readConfig().sales_pipeline_label ?? "").trim();
  if (label && !/^[A-Za-z0-9 _&()\/.-]{1,80}$/.test(label)) throw new Error("clients/hubspot.json: sales_pipeline_label has characters that are not allowed");
  return label;
}

/**
 * Which HubSpot notes are recorded sales calls: notes whose body contains `host` (the meeting recorder's link,
 * default app.fireflies.ai) and none of `exclude_markers` (e.g. headings of AI research notes). Values are checked
 * so they can be inlined into warehouse SQL.
 */
export function callNoteConfig(): { host: string; markers: string[] } {
  const c = readConfig().call_notes ?? {};
  const host = String(c.host ?? "app.fireflies.ai").trim().toLowerCase();
  if (!/^[a-z0-9.-]{3,100}$/.test(host)) throw new Error("clients/hubspot.json: call_notes.host must be a plain host name");
  const markers = (c.exclude_markers ?? []).map((m) => String(m).trim()).filter(Boolean);
  for (const m of markers) if (!/^[A-Za-z0-9 _-]{2,60}$/.test(m)) throw new Error(`clients/hubspot.json: call_notes.exclude_markers entry "${m}" may hold only letters, digits, spaces, _ and -`);
  return { host, markers };
}

let columns: Set<string> | null = null;
let loading: Promise<void> | null = null;

/** Reads which HubSpot columns exist (once per process). Call before hf(). */
export async function loadHubspotFields(graphed: Graphed): Promise<void> {
  if (hubspotSchema() === NOT_CONFIGURED) throw new Error("clients/hubspot.json has no schema yet: set it to your HubSpot warehouse schema (hubspot_xxxxxx), then deploy again");
  if (columns) return;
  loading ??= (async () => {
    const { results } = await graphed.warehouse.query<{ t: string; c: string }>(
      `select table as t, name as c from system.columns where database = %(db)s`,
      { db: hubspotSchema() },
    );
    columns = new Set(results.map((r) => `${r.t}.${r.c}`));
  })().catch((e) => {
    loading = null;
    throw e;
  });
  await loading;
}

/**
 * `${alias}${column}` when the HubSpot table has that column, else NULL.
 * Before loadHubspotFields() has run it assumes the column exists.
 */
export function hf(table: string, column: string, alias = ""): string {
  if (!/^[a-z0-9_]+$/.test(table) || !/^[a-z0-9_]+$/.test(column)) throw new Error(`bad HubSpot field ${table}.${column}`);
  if (columns && !columns.has(`${table}.${column}`)) return "NULL";
  return `${alias}${column}`;
}

/** True when the HubSpot schema has this table (after loadHubspotFields). */
export function hasHubspotTable(table: string): boolean {
  if (!columns) return true;
  for (const k of columns) if (k.startsWith(`${table}.`)) return true;
  return false;
}

/** Test hook: use this config instead of clients/hubspot.json. */
export function setHubspotConfigForTest(cfg: HubspotConfig | null): void {
  config = cfg;
  configVersion++;
}
/** Bumped whenever the config changes, so derived maps can rebuild. */
export let configVersion = 0;

/** Test hook: set the known columns directly. */
export function setHubspotFieldsForTest(list: string[] | null): void {
  columns = list ? new Set(list) : null;
  loading = null;
}
