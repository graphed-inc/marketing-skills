import { exportResponse } from "@/lib/exporting";

export const dynamic = "force-dynamic";

// Browser export (behind the Graphed gateway). Agents use /api/v1/export.
export async function GET(req: Request): Promise<Response> {
  return exportResponse(new URL(req.url).searchParams, "web user");
}
