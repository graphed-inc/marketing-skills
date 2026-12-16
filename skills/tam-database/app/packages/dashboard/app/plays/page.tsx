import Link from "next/link";
import { ArrowRight, TriangleAlert } from "lucide-react";
import { getTeamDb } from "@app/core";
import { ALL_PLAYS, STAGES, type Play, type StageKey } from "@app/core/tam/plays";
import { filtersToParams, type searchAccounts } from "@app/core/tam/query";
import { whyNow, type WhyNowRow } from "@app/core/tam/why-now";
import { audienceSyncOverview } from "@app/core/tam/ad-audience-sync";
import { integrationDemand, type IntegrationDemand } from "@app/core/tam/integration-gaps";
import { integrationLabel } from "@app/core/tam/integrations";

import { playResults } from "@/lib/cached";
import { AudienceSyncStatus } from "@/components/audience-sync-status";
import { DownloadDialog } from "@/components/download-dialog";
import { WhyNowBadges } from "@/components/why-now-badges";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

// One funnel, cold → warm. Stage colours run from cool blue to warm orange so the direction
// reads at a glance; the overview bars narrow toward the bottom like a funnel.
const TONE: Record<StageKey, string> = {
  cold: "bg-sky-200 text-sky-950 dark:bg-sky-900 dark:text-sky-50",
  trigger: "bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-50",
  seen: "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-50",
  site: "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-50",
  talked: "bg-amber-200 text-amber-950 dark:bg-amber-900 dark:text-amber-50",
  deal: "bg-orange-300 text-orange-950 dark:bg-orange-800 dark:text-orange-50",
};
const WIDTH = ["md:w-full", "md:w-[92%]", "md:w-[84%]", "md:w-[76%]", "md:w-[68%]", "md:w-[60%]"];

type PlayResult = { count: number; top: Awaited<ReturnType<typeof searchAccounts>>["rows"] };

export default async function PlaysPage() {
  const db = getTeamDb();
  let dbError: string | null = null;
  let results: PlayResult[] = [];
  let fit: { subsegment: string; per_k: number }[] = [];
  let countedAt: string | null = null;
  try {
    // Cached up to 15 minutes (lib/cached.ts): ~25 plays each need a count and a top 3, which took ~11 s per load.
    const cached = await playResults();
    results = ALL_PLAYS.map((p) => cached.results.find((r) => r.slug === p.slug) ?? { count: 0, top: [] });
    fit = cached.fit;
    countedAt = cached.at;
  } catch (e) {
    dbError = e instanceof Error ? e.message : "database unreachable";
  }
  // Separate from the play counts so a missing table (before migration 0013) never blanks the page.
  const syncs = await audienceSyncOverview(db).catch(() => []);
  const synced = new Set(syncs.filter((x) => x.enabled).map((x) => x.slug));
  // Also separate: before migration 0015 the column does not exist.
  const demand = await integrationDemand(db).catch(() => [] as IntegrationDemand[]);
  const now = Date.now();
  const result = (slug: string) => results[ALL_PLAYS.findIndex((p) => p.slug === slug)];
  const stages = STAGES.map((s) => ({ ...s, plays: ALL_PLAYS.filter((p) => p.stage === s.key) })).filter((s) => s.plays.length);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Plays</h1>
        <p className="text-sm text-muted-foreground">
          Every play, coldest at the top and warmest at the bottom. Each step down, we know more about them and they&apos;ve engaged more with us.
          Customers and off-limits HubSpot stages are hidden; open deals appear only in the last step. Downloads are CSV files for you to upload
          yourself; nothing is sent to any tool.
        </p>
        {countedAt && (
          <p className="text-xs text-muted-foreground">
            Counts as of {new Date(countedAt).toLocaleTimeString("en-US", { timeZone: "America/New_York", timeStyle: "short" })} ET (refreshed every 15 minutes).
            For the single ranked list of who to call first, see <Link href="/top" className="underline">Top accounts</Link>.
          </p>
        )}
      </div>
      {dbError && (
        <Alert variant="destructive">
          <TriangleAlert className="h-4 w-4" />
          <AlertTitle>Database not reachable</AlertTitle>
          <AlertDescription>{dbError}</AlertDescription>
        </Alert>
      )}

      <nav aria-label="Funnel" className="flex flex-col items-center gap-1">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Coldest</span>
        {stages.map((s, i) => (
          <a key={s.key} href={`#stage-${s.key}`}
            className={cn("flex w-full items-center justify-between gap-3 rounded-md px-4 py-2 text-sm transition-opacity hover:opacity-80", WIDTH[i], TONE[s.key])}>
            <span className="flex items-center gap-2 font-medium">
              <span className="tabular-nums opacity-60">{i + 1}</span>
              {s.title}
            </span>
            <span className="text-xs opacity-75">{s.signal} · {s.plays.length} {s.plays.length === 1 ? "play" : "plays"}</span>
          </a>
        ))}
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Warmest</span>
      </nav>

      <div className="flex flex-col">
        {stages.map((s, i) => {
          const stageSyncs = syncs.filter((x) => s.plays.some((p) => p.slug === x.slug));
          return (
            <section key={s.key} id={`stage-${s.key}`} className="relative scroll-mt-6 pb-10 pl-12">
              {i < stages.length - 1 && <span aria-hidden className="absolute bottom-0 left-4 top-9 w-px bg-border" />}
              <span className={cn("absolute left-0 top-0 flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold", TONE[s.key])}>{i + 1}</span>
              <div className="mb-4 space-y-1">
                <h2 className="text-xl font-semibold tracking-tight">{s.title}</h2>
                <p className="text-sm text-muted-foreground">
                  <span className="font-medium text-foreground">What we know:</span> {s.know}{" "}
                  <span className="font-medium text-foreground">Goal:</span> {s.goal}
                </p>
              </div>
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {s.plays.map((p) => (
                  <PlayCard key={p.slug} play={p} r={result(p.slug)} now={now} synced={synced.has(p.slug)}
                    extra={p.filters.fit_subsegment && fit.length > 0 ? (
                      <p><span className="text-muted-foreground">Sub-segments today:</span> {fit.map((x) => `${x.subsegment} (${x.per_k}/1K)`).join(", ")}</p>
                    ) : null} />
                ))}
              </div>
              {stageSyncs.length > 0 && <div className="mt-4"><AudienceSyncStatus syncs={stageSyncs} /></div>}
            </section>
          );
        })}
      </div>
      <DemandTable rows={demand} />
    </div>
  );
}

// What prospects asked for, so product sees demand per integration. Each row opens the Accounts
// list with every HubSpot stage shown, so the count on the row matches the list.
function DemandTable({ rows }: { rows: IntegrationDemand[] }) {
  const top = rows.slice(0, 15);
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Integrations prospects asked for</CardTitle>
        <CardDescription>
          From the HubSpot &quot;integration missing&quot; deal field and the real lost reasons.
          {rows.length > top.length ? ` Top ${top.length} of ${rows.length}.` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {top.length === 0 ? (
          <p className="text-sm text-muted-foreground">No integration asks recorded yet. They fill in after the next daily CRM sync.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Integration</TableHead>
                <TableHead className="text-right">Accounts that asked</TableHead>
                <TableHead className="text-right">Lost over it</TableHead>
                <TableHead>Shipped</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {top.map((r) => (
                <TableRow key={r.slug}>
                  <TableCell className="font-medium">{integrationLabel(r.slug)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.asked.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.lost.toLocaleString()}</TableCell>
                  <TableCell>{r.shipped_at ? <Badge>Shipped {r.shipped_at}</Badge> : <span className="text-muted-foreground">No</span>}</TableCell>
                  <TableCell className="text-right">
                    <Link href={`/?integration_gap=${r.slug}&crm_exclude=none`} className="text-sm underline">View accounts</Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function PlayCard({ play: p, r, now, extra, synced }: { play: Play; r?: PlayResult; now: number; extra?: React.ReactNode; synced?: boolean }) {
  const qs = filtersToParams(p.filters).toString();
  return (
    <Card className="flex flex-col">
      <CardHeader className="space-y-2 pb-3">
        <div className="flex items-start justify-between gap-3">
          <CardTitle className="text-base leading-snug">{p.title}</CardTitle>
          <span className="text-2xl font-semibold tabular-nums">{r ? r.count.toLocaleString() : "—"}</span>
        </div>
        <CardDescription>{p.why}</CardDescription>
        <div className="flex flex-wrap items-center gap-1">
          {p.section === "ads" && <Badge variant="outline">Ad audience</Badge>}
          <Badge variant="secondary">{p.who}</Badge>
          {synced && <Badge>Sent to Primer daily</Badge>}
          <span className="text-xs text-muted-foreground">{p.source}</span>
        </div>
      </CardHeader>
      <CardContent className="flex-1 space-y-3 text-sm">
        {p.angle && <p><span className="text-muted-foreground">Creative angle:</span> {p.angle}</p>}
        <p><span className="text-muted-foreground">How to run it:</span> {p.channel}</p>
        {extra}
        {r && r.top.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">Top accounts</p>
            {r.top.map((a) => (
              <div key={a.id} className="space-y-1">
                <Link href={`/accounts/${a.id}`} className="font-medium hover:underline">{a.name ?? a.domain}</Link>
                <WhyNowBadges tags={whyNow(a as unknown as WhyNowRow, now)} max={3} />
              </div>
            ))}
          </div>
        )}
        {r && r.count === 0 && <p className="text-xs text-muted-foreground">{p.emptyHint ?? "No accounts match today."}</p>}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        <Button size="sm" asChild>
          <Link href={`/?${qs}`}>View accounts <ArrowRight /></Link>
        </Button>
        <DownloadDialog qs={qs} play={p.slug} count={r?.count} defaultFormat={p.primary} size="sm" viewHref={`/?${qs}`} />
      </CardFooter>
    </Card>
  );
}
