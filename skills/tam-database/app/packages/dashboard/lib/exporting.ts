import "server-only";
import { getTeamDb, teamWrite } from "@app/core";
import { buildExport, EXPORT_FORMATS, type ExportFormat } from "@app/core/tam/export";
import { parseFilters, showsCustomers, type Filters } from "@app/core/tam/query";
import { getSegment } from "@app/core/tam/segments";

/**
 * Shared by the UI export route and the API export route. Reads only; records the snapshot.
 * The UI (behind the Graphed login) sees everything; an API key passes its scopes as includeContacts / allowCustomers.
 */
export async function exportResponse(params: URLSearchParams, requestedBy: string, access: { includeContacts?: boolean; allowCustomers?: boolean } = {}): Promise<Response> {
  const includeContacts = access.includeContacts ?? true;
  const db = getTeamDb();
  const format = (params.get("format") ?? "full") as ExportFormat;
  if (!EXPORT_FORMATS.includes(format)) return Response.json({ error: `format must be one of ${EXPORT_FORMATS.join(", ")}` }, { status: 400 });
  let filters: Filters;
  let segment: { id: string; version: number; slug: string } | null = null;
  const slug = params.get("segment_slug");
  if (slug) {
    const s = await getSegment(db, slug);
    if (!s) return Response.json({ error: `segment '${slug}' not found` }, { status: 404 });
    const p = parseFilters(s.filters as Record<string, unknown>);
    if (!p.ok) return Response.json({ error: p.error }, { status: 400 });
    filters = p.filters;
    segment = { id: s.id, version: s.version, slug: s.slug };
  } else {
    const p = parseFilters(params);
    if (!p.ok) return Response.json({ error: p.error }, { status: 400 });
    filters = p.filters;
  }
  if (access.allowCustomers === false && showsCustomers(filters)) return Response.json({ error: 'forbidden: an export that shows current customers needs a key with the "customers" scope' }, { status: 403 });
  if (!includeContacts && format === "sequence") return Response.json({ error: 'forbidden: format=sequence lists people and needs a key with the "contacts" scope' }, { status: 403 });
  const out = await buildExport(db, filters, { writer: teamWrite, requestedBy, segmentId: segment?.id, segmentVersion: segment?.version }, format, { includeContacts });
  const label = params.get("play") ?? (segment ? `${segment.slug}-v${segment.version}` : "export");
  const name = `tam-${label.replace(/[^a-z0-9-]/gi, "")}${format === "full" ? "" : `-${format}`}-${new Date().toISOString().slice(0, 10)}.csv`;
  return new Response(out.csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}"`,
      "x-export-id": out.exportId,
      "x-row-count": String(out.rowCount),
      "x-truncated": String(out.truncated),
    },
  });
}
