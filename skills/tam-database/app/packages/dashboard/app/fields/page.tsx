import { getTeamDb } from "@app/core";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const dynamic = "force-dynamic";

export default async function FieldsPage() {
  const fields = await getTeamDb().selectFrom("field_definitions").selectAll().orderBy("field_group").orderBy("key").execute();
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Data dictionary</h1>
        <p className="text-sm text-muted-foreground">What every field means, how fresh it must be, and which source wins when sources disagree.</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{fields.length} fields</CardTitle>
          <CardDescription>Also at /api/v1/fields.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Field</TableHead>
                <TableHead>Meaning</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Fresh for</TableHead>
                <TableHead>Date basis</TableHead>
                <TableHead>Precedence</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {fields.map((f) => (
                <TableRow key={f.key}>
                  <TableCell><div className="font-medium">{f.label}</div><div className="text-xs text-muted-foreground">{f.key} · {f.field_group}</div></TableCell>
                  <TableCell className="max-w-md text-xs">{f.meaning}{f.allowed_values ? <div className="mt-1 text-muted-foreground">Values: {(f.allowed_values as string[]).join(", ")}</div> : null}</TableCell>
                  <TableCell className="text-xs">{f.type}{f.units ? ` (${f.units})` : ""}{f.column_name ? <Badge variant="outline" className="ml-1">filterable</Badge> : null}</TableCell>
                  <TableCell className="text-xs">{f.freshness_days ? `${f.freshness_days} d` : "—"}{f.window_days ? ` · window ${f.window_days} d` : ""}</TableCell>
                  <TableCell className="text-xs">{f.date_basis}</TableCell>
                  <TableCell className="max-w-xs text-xs text-muted-foreground">{f.kind}: {f.source_precedence}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
