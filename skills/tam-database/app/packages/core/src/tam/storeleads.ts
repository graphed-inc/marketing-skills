import { z } from "zod";
import { envSlice } from "../config";

// Store Leads REST (subscription, no per-call charge). The only reliable "is this an online
// store, and how big" source: DataForSEO-style storefront scans miss enterprise platforms.
//   estimated_sales is MONTHLY, in CENTS → annual USD = value × 12 / 100.
//   404 = definitively not a store in Store Leads' index.

const env = z.object({ STORELEADS_TOKEN: z.string().min(10, "STORELEADS_TOKEN is not set") });

export interface StoreInfo {
  domain: string;
  name: string | null;
  platform: string | null;
  annualUsd: number | null;
  countryCode: string | null;
  region: string | null;
  categories: string[];
  employees: number | null;
  state: string | null; // Active | Inactive | …
  /** estimated monthly visits; absent on records collected before visits were stored */
  visits?: number | null;
  /** social profiles from contact_info; Store Leads counts followers for TikTok/YouTube/Pinterest/X, never Instagram */
  socials?: { type: string; url: string; followers: number | null }[];
}

export const STORE_FIELDS = "name,merchant_name,platform,estimated_sales,estimated_visits,country_code,administrative_area_level_1,state,employee_count,categories,contact_info";
const SOCIAL_TYPES = new Set(["instagram", "tiktok", "youtube", "pinterest", "twitter", "facebook"]);

/** One Store Leads domain record → StoreInfo. */
export function storeFromApi(domain: string, d: Record<string, unknown>): StoreInfo {
  const sales = Number(d.estimated_sales);
  const visits = Number(d.estimated_visits);
  return {
    domain,
    name: (d.merchant_name as string) || null,
    platform: (d.platform as string) || null,
    annualUsd: Number.isFinite(sales) && sales > 0 ? Math.round((sales * 12) / 100) : null,
    countryCode: (d.country_code as string) || null,
    region: (d.administrative_area_level_1 as string) || null,
    categories: Array.isArray(d.categories) ? (d.categories as string[]) : [],
    employees: Number.isFinite(Number(d.employee_count)) && d.employee_count !== null ? Number(d.employee_count) : null,
    state: (d.state as string) || null,
    visits: Number.isFinite(visits) && visits > 0 ? visits : null,
    socials: ((d.contact_info as { type?: string; value?: string; followers?: number }[] | undefined) ?? [])
      .filter((c) => c.type && SOCIAL_TYPES.has(c.type) && c.value)
      .map((c) => ({ type: c.type!, url: c.value!, followers: typeof c.followers === "number" ? c.followers : null })),
  };
}

export type StoreLookup = { found: true; store: StoreInfo } | { found: false } | { error: string };

export async function lookupStore(domain: string): Promise<StoreLookup> {
  const token = envSlice(env).STORELEADS_TOKEN;
  const auth = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
  const url = `https://storeleads.app/json/api/v1/all/domain/${encodeURIComponent(domain)}?fields=${STORE_FIELDS}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { headers: { authorization: auth, "user-agent": "tam-database/1.0" }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      if (attempt === 4) return { error: (e as Error).message.slice(0, 200) };
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    if (res.status === 404) return { found: false };
    if (res.status === 429) { await new Promise((r) => setTimeout(r, 3000 * (attempt + 1))); continue; }
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const body = (await res.json()) as { domain?: Record<string, unknown> };
    return { found: true, store: storeFromApi(domain, body.domain ?? {}) };
  }
  return { error: "rate limited" };
}
