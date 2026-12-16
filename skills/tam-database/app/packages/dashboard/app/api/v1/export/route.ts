import { exportResponse } from "@/lib/exporting";
import { hasScope, withReader } from "@/lib/api";

export const dynamic = "force-dynamic";

// GET /api/v1/export?segment_slug=pet-warm  or  ?<filters>  → CSV (max 25,000 rows; x-truncated header).
// 10 exports an hour per key. Person columns and format=sequence need the contacts scope; customers need the customers scope.
export const GET = withReader(
  async (req, key) => exportResponse(new URL(req.url).searchParams, `api:${key.name}`, { includeContacts: hasScope(key, "contacts"), allowCustomers: hasScope(key, "customers") }),
  { kind: "export" },
);
