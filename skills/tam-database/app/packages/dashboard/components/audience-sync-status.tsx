import { CircleCheck, CircleDashed, TriangleAlert } from "lucide-react";
import type { audienceSyncOverview } from "@app/core/tam/ad-audience-sync";
import { PLAY_BY_SLUG } from "@app/core/tam/plays";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

// Which ad audiences are launched and live. One row per play pushed to Primer (optional ad-audience tool) daily.

type Sync = Awaited<ReturnType<typeof audienceSyncOverview>>[number];

const ago = (d: Date | string | null | undefined) => {
  if (!d) return "never";
  const h = (Date.now() - new Date(d).getTime()) / 36e5;
  return h < 1 ? "under an hour ago" : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
};

const RUN_LABEL: Record<string, string> = {
  ok: "Sent", dry_run: "Dry run", no_key: "Waiting for a Primer API key", refused: "Held back (list shrank by over half)", error: "Failed", running: "Running",
};

function PrimerState({ s }: { s: Sync }) {
  const a = s.primer_status?.audience;
  if (a) {
    const st = (a.status ?? "unknown").toLowerCase();
    const variant = a.has_error || st === "incomplete" ? "destructive" : a.is_live || st === "live" || st === "ready" ? "default" : "secondary";
    return (
      <div className="space-y-1">
        <Badge variant={variant}>{a.is_live ? "Live" : a.status ?? "unknown"}</Badge>
        <p className="text-xs text-muted-foreground">
          {a.destinations.length ? `To ${a.destinations.join(", ")}` : "No destinations set"}
          {a.people != null && ` · ${a.people.toLocaleString()} people`}
          {a.companies != null && ` · ${a.companies.toLocaleString()} companies`}
        </p>
      </div>
    );
  }
  return <p className="text-xs text-muted-foreground">{s.primer_status_error ?? "Not checked yet"}</p>;
}

export function AudienceSyncStatus({ syncs }: { syncs: Sync[] }) {
  if (!syncs.length) return null;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Live in Primer</CardTitle>
        <CardDescription>
          Ad audiences pushed to Primer once a day (3pm ET). Accounts that leave a list (became a customer or open deal, or aged out) go
          to an exits dataset the Primer audience excludes. Primer rebuilds the audience in Meta and LinkedIn on its own daily refresh.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Audience</TableHead>
              <TableHead className="text-right">Accounts in Primer</TableHead>
              <TableHead>Last push</TableHead>
              <TableHead>Primer audience</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {syncs.map((s) => {
              const r = s.lastRun;
              const ok = r?.status === "ok";
              return (
                <TableRow key={s.slug}>
                  <TableCell className="align-top">
                    <p className="font-medium">{s.primer_audience_name}</p>
                    <p className="text-xs text-muted-foreground">
                      {PLAY_BY_SLUG.get(s.slug)?.title ?? s.slug} · dataset {s.primer_dataset}{!s.enabled && " · paused"}
                    </p>
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums">
                    {s.inPrimer.toLocaleString()}
                    {r?.list_size != null && r.status !== "ok" && <p className="text-xs text-muted-foreground">{r.list_size.toLocaleString()} in today&apos;s list</p>}
                  </TableCell>
                  <TableCell className="align-top">
                    <div className="flex items-center gap-1.5 text-sm">
                      {ok ? <CircleCheck className="h-4 w-4 text-muted-foreground" /> : r?.status === "error" || r?.status === "refused" ? <TriangleAlert className="h-4 w-4 text-destructive" /> : <CircleDashed className="h-4 w-4 text-muted-foreground" />}
                      {r ? RUN_LABEL[r.status] ?? r.status : "Not run yet"}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {r && `${ago(r.finished_at ?? r.started_at)}`}
                      {ok && ` · +${r.joined ?? 0} new, ${r.returned ? `${r.returned} back, ` : ""}${r.exited ?? 0} left`}
                      {!ok && s.lastOkAt && ` · last sent ${ago(s.lastOkAt)}`}
                    </p>
                    {r?.error && !ok && <p className="text-xs text-destructive">{r.error}</p>}
                  </TableCell>
                  <TableCell className="align-top"><PrimerState s={s} /></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
