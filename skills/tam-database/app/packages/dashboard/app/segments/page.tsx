import Link from "next/link";
import { CircleCheck } from "lucide-react";
import { getTeamDb } from "@app/core";
import { filtersToParams, parseFilters } from "@app/core/tam/query";
import { listSegments } from "@app/core/tam/segments";

import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { day } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function SegmentsPage({ searchParams }: { searchParams: { saved?: string; v?: string } }) {
  const segments = await listSegments(getTeamDb());
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Saved segments</h1>
        <p className="text-sm text-muted-foreground">Named, versioned filters. Re-saving with the same name creates a new version; exports record the exact account IDs.</p>
      </div>
      {searchParams.saved && (
        <Alert>
          <CircleCheck className="h-4 w-4" />
          <AlertTitle>Saved “{searchParams.saved}” (version {searchParams.v})</AlertTitle>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{segments.length} segments</CardTitle>
          <CardDescription>Agents can read these at /api/v1/segments/&lt;slug&gt;.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Segment</TableHead>
                <TableHead>Filters</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>By</TableHead>
                <TableHead>Updated</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {segments.map((s) => {
                const parsed = parseFilters(s.filters as Record<string, unknown>);
                const qs = parsed.ok ? filtersToParams(parsed.filters).toString() : "";
                return (
                  <TableRow key={s.id}>
                    <TableCell><div className="font-medium">{s.name}</div><div className="text-xs text-muted-foreground">{s.slug}</div></TableCell>
                    <TableCell className="max-w-xs truncate text-xs text-muted-foreground">{decodeURIComponent(qs).replace(/&/g, " · ") || "all accounts"}</TableCell>
                    <TableCell>v{s.version}</TableCell>
                    <TableCell className="text-xs">{s.created_by}</TableCell>
                    <TableCell className="text-xs">{day(s.updated_at)}</TableCell>
                    <TableCell className="space-x-2 whitespace-nowrap text-right">
                      <Button size="sm" variant="outline" asChild><Link href={`/?${qs}`}>Open</Link></Button>
                      <Button size="sm" variant="outline" asChild><a href={`/export?segment_slug=${s.slug}`}>Export</a></Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
