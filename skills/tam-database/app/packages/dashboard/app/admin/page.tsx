import { sql } from "kysely";
import { getDb } from "@app/core";
import { teamAccessMode } from "@app/core/db/index";

import { REP_FLAG_LABEL, flagReview, type RepFlag } from "@app/core/tam/flags";
import { integrationDemand, readShipped } from "@app/core/tam/integration-gaps";
import { INTEGRATIONS, integrationLabel } from "@app/core/tam/integrations";

import { adminLoginAction, adminLogoutAction, shipIntegrationAction, unshipIntegrationAction } from "@/app/actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isAdmin } from "@/lib/admin";
import { day } from "@/lib/format";

export const dynamic = "force-dynamic";

function Login({ error }: { error?: string }) {
  return (
    <div className="mx-auto w-full max-w-sm">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Admin</CardTitle>
          <CardDescription>Imports, the review queue, refresh requests and enrichment spend. Team members don&apos;t need this.</CardDescription>
        </CardHeader>
        <CardContent>
          {error && <p className="mb-3 text-sm text-destructive">{error === "not_configured" ? "ADMIN_KEY is not set for this service." : error === "too_many" ? "Too many tries. Wait 10 minutes and try again." : "Wrong key."}</p>}
          <form action={adminLoginAction} className="space-y-3">
            <Input name="key" type="password" placeholder="Admin key" required />
            <Button type="submit" className="w-full">Sign in</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export default async function AdminPage({ searchParams }: { searchParams: { error?: string } }) {
  if (!isAdmin()) return <Login error={searchParams.error} />;
  const db = getDb();
  const [imports, review, requests, jobs, limits, settings, keys, spend] = await Promise.all([
    db.selectFrom("imports").selectAll().orderBy("id", "desc").limit(20).execute(),
    db.selectFrom("source_rows").select(["id", "import_id", "row_number", "domain_raw", "reason", "review_note"]).where("result", "=", "review").where("review_status", "=", "open").orderBy("id").limit(100).execute(),
    db.selectFrom("refresh_requests").selectAll().orderBy("id", "desc").limit(50).execute(),
    db.selectFrom("enrichment_jobs").selectAll().orderBy("id", "desc").limit(20).execute(),
    db.selectFrom("spend_limits").selectAll().execute(),
    db.selectFrom("app_settings").selectAll().execute(),
    db.selectFrom("api_keys").select(["id", "name", "key_prefix", "created_by", "created_at", "revoked_at"]).orderBy("id").execute(),
    sql<{ settled: string; pending: string; runs: number }>`select coalesce(sum(billed_usd) filter (where billing_settled),0) settled, coalesce(sum(max_usd) filter (where not billing_settled),0) pending, count(*)::int runs from provider_runs`.execute(db),
  ]);
  // Own try so a database without migration 0015 still renders the rest of the page.
  const [shipped, demand, flags] = await Promise.all([readShipped(db).catch(() => []), integrationDemand(db).catch(() => []), flagReview(db).catch(() => ({ open: [], badFitBySource: [] }))]);
  const slugChoices = [...new Set([...INTEGRATIONS.map((i) => i.slug), ...demand.map((d) => d.slug)])].sort();
  const paid = settings.find((s) => s.key === "paid_enrichment_enabled")?.value === true;
  const mode = teamAccessMode();
  const s = spend.rows[0];

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
          <p className="text-sm text-muted-foreground">Approvals and paid runs are CLI commands (npm run enrich) so every approval is recorded with its cap.</p>
        </div>
        <form action={adminLogoutAction}><Button variant="outline" size="sm">Sign out</Button></form>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <Card><CardHeader className="pb-2"><CardDescription>Paid enrichment</CardDescription><CardTitle>{paid ? <Badge variant="warning">enabled</Badge> : <Badge variant="success">disabled</Badge>}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Limits</CardDescription><CardTitle className="text-base">{limits.map((l) => `${l.scope} $${l.cap_usd}`).join(" · ")}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Spend to date</CardDescription><CardTitle className="text-base">${Number(s.settled).toFixed(4)} settled{Number(s.pending) > 0 ? ` + up to $${Number(s.pending).toFixed(4)} pending` : ""} · {s.runs} runs</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Team DB access</CardDescription><CardTitle className="text-base">{mode === "team_role" ? <Badge variant="success">least-privilege role</Badge> : <Badge variant="warning">owner, read-only sessions</Badge>}</CardTitle></CardHeader></Card>
      </div>

      {mode !== "team_role" && (
        <Alert>
          <AlertTitle>Team reads use read-only sessions on the owner login</AlertTitle>
          <AlertDescription>Set TEAM_DB_PASSWORD and redeploy to switch team reads to the tam_team role (SELECT-only on account data).</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Shipped integrations</CardTitle>
          <CardDescription>
            When product ships an integration, add it here. Accounts that asked for it get a why-now tag and join the &quot;We built what they asked for&quot; play.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {searchParams.error === "bad_integration" && <p className="text-sm text-destructive">Pick an integration and a date (YYYY-MM-DD).</p>}
          <form action={shipIntegrationAction} className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <label htmlFor="ship-slug" className="text-xs text-muted-foreground">Integration</label>
              <Input id="ship-slug" name="slug" list="integration-slugs" placeholder="stripe_payments" required className="w-56" />
              <datalist id="integration-slugs">
                {slugChoices.map((s) => <option key={s} value={s}>{integrationLabel(s)}</option>)}
              </datalist>
            </div>
            <div className="space-y-1">
              <label htmlFor="ship-date" className="text-xs text-muted-foreground">Shipped on</label>
              <Input id="ship-date" name="date" type="date" required className="w-44" />
            </div>
            <div className="space-y-1">
              <label htmlFor="ship-note" className="text-xs text-muted-foreground">Note</label>
              <Input id="ship-note" name="note" placeholder="Optional" className="w-64" />
            </div>
            <Button type="submit" size="sm">Mark shipped</Button>
          </form>
          {shipped.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing marked shipped yet.</p>
          ) : (
            <Table>
              <TableHeader><TableRow><TableHead>Integration</TableHead><TableHead>Shipped</TableHead><TableHead>Accounts that asked</TableHead><TableHead>Note</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {shipped.map((e) => (
                  <TableRow key={e.slug}>
                    <TableCell className="font-medium">{integrationLabel(e.slug)} <span className="text-xs text-muted-foreground">{e.slug}</span></TableCell>
                    <TableCell className="text-xs">{e.shipped_at}</TableCell>
                    <TableCell className="tabular-nums">{demand.find((d) => d.slug === e.slug)?.asked ?? 0}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{e.note || "—"}</TableCell>
                    <TableCell className="text-right">
                      <form action={unshipIntegrationAction}><input type="hidden" name="slug" value={e.slug} /><Button type="submit" variant="outline" size="sm">Remove</Button></form>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Imports</CardTitle><CardDescription>Every row lands in exactly one bucket; “reconciled” means the buckets add up to rows read.</CardDescription></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>#</TableHead><TableHead>File</TableHead><TableHead>As of</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Rows</TableHead><TableHead>Results</TableHead><TableHead>Unmapped columns</TableHead></TableRow></TableHeader>
            <TableBody>
              {imports.map((i) => {
                const c = i.counts as Record<string, number>;
                const sum = ["inserted", "updated", "refreshed", "unchanged", "duplicate_in_file", "review", "rejected"].reduce((a, k) => a + (c[k] ?? 0), 0);
                return (
                  <TableRow key={i.id}>
                    <TableCell>{i.id}</TableCell>
                    <TableCell className="text-xs"><div>{i.file_name}</div><div className="text-muted-foreground">{i.source_name} · {i.checksum_sha256.slice(0, 12)}…{i.storage_key ? " · original stored" : ""}</div></TableCell>
                    <TableCell className="text-xs">{day(i.as_of)}</TableCell>
                    <TableCell><Badge variant={i.status === "completed" ? "success" : i.status === "failed" ? "destructive" : "secondary"}>{i.status}</Badge></TableCell>
                    <TableCell className="text-right tabular-nums">{(i.total_rows ?? i.processed_rows).toLocaleString()}</TableCell>
                    <TableCell className="text-xs">
                      {Object.entries(c).filter(([k, v]) => v && k !== "observations_written" && k !== "value_warnings").map(([k, v]) => `${k} ${v.toLocaleString()}`).join(" · ")}
                      <div className="text-muted-foreground">{c.observations_written?.toLocaleString() ?? 0} observations · {c.value_warnings ?? 0} value warnings · {i.status === "completed" ? (sum === i.total_rows ? "reconciled ✓" : `NOT reconciled (${sum} ≠ ${i.total_rows})`) : ""}</div>
                    </TableCell>
                    <TableCell className="max-w-xs text-xs text-muted-foreground">{(i.unmapped_columns as string[]).join(", ") || "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Review queue ({review.length}{review.length === 100 ? "+" : ""})</CardTitle><CardDescription>Rows without a usable domain. Never dropped, never merged by name.</CardDescription></CardHeader>
          <CardContent>
            <Table>
              <TableHeader><TableRow><TableHead>Import · row</TableHead><TableHead>Domain cell</TableHead><TableHead>Reason / hint</TableHead></TableRow></TableHeader>
              <TableBody>
                {review.map((r) => (
                  <TableRow key={r.id}><TableCell className="text-xs">#{r.import_id} · {r.row_number}</TableCell><TableCell className="text-xs">{r.domain_raw || "(blank)"}</TableCell><TableCell className="text-xs">{r.reason}{r.review_note ? <div className="text-muted-foreground">{r.review_note}</div> : null}</TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Refresh requests</CardTitle><CardDescription>From the team. Plan them with npm run enrich -- plan.</CardDescription></CardHeader>
          <CardContent>
            <Table>
              <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Accounts</TableHead><TableHead>Fields</TableHead><TableHead>By</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
              <TableBody>
                {requests.map((r) => (
                  <TableRow key={r.id}><TableCell>{r.id}</TableCell><TableCell className="text-xs">{r.account_ids.join(", ")}</TableCell><TableCell className="text-xs">{r.fields.join(", ")}</TableCell><TableCell className="text-xs">{r.requested_by}<div className="text-muted-foreground">{r.note}</div></TableCell><TableCell><Badge variant="outline">{r.status}</Badge></TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Enrichment jobs</CardTitle><CardDescription>Estimated vs actual, per job. Pending billing keeps its reservation until it settles.</CardDescription></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Stage</TableHead><TableHead>Status</TableHead><TableHead>Accounts</TableHead><TableHead>Groups</TableHead><TableHead className="text-right">Est.</TableHead><TableHead className="text-right">Cap</TableHead><TableHead>Result</TableHead></TableRow></TableHeader>
            <TableBody>
              {jobs.map((j) => {
                const r = j.report as { accounts?: { attempted: number; enriched: number }; usd?: { actualSettled: number; pendingBillingWorstCase: number }; stopReason?: string } | null;
                return (
                  <TableRow key={j.id}>
                    <TableCell>{j.id}</TableCell><TableCell className="text-xs">{j.stage}</TableCell>
                    <TableCell><Badge variant={j.status === "done" ? "success" : j.status === "paused" ? "warning" : "secondary"}>{j.status}</Badge></TableCell>
                    <TableCell className="tabular-nums">{j.account_ids.length}</TableCell><TableCell className="text-xs">{j.groups.join(", ")}</TableCell>
                    <TableCell className="text-right tabular-nums">${Number(j.est_usd).toFixed(4)}</TableCell>
                    <TableCell className="text-right tabular-nums">{j.cap_usd === null ? "—" : `$${Number(j.cap_usd).toFixed(2)}`}</TableCell>
                    <TableCell className="text-xs">{r?.accounts ? `${r.accounts.enriched}/${r.accounts.attempted} enriched · $${r.usd?.actualSettled.toFixed(4)} actual${r.usd && r.usd.pendingBillingWorstCase > 0 ? ` + ≤$${r.usd.pendingBillingWorstCase.toFixed(4)} pending` : ""}` : "—"}{r?.stopReason ? <div className="text-muted-foreground">stopped: {r.stopReason}</div> : null}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Rep flags</CardTitle>
          <CardDescription>Set on account pages. Fix wrong data at the source; a bad-fit cluster from one source means a gate rule to tighten.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {flags.badFitBySource.length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs">
              {flags.badFitBySource.map((r, i) => <Badge key={i} variant="outline">{r.n} bad fit · {r.source}{r.segment ? ` · ${r.segment}` : ""}{r.category ? ` · ${r.category}` : ""}</Badge>)}
            </div>
          )}
          {flags.open.length === 0 ? <p className="text-sm text-muted-foreground">No flags.</p> : (
            <Table>
              <TableHeader><TableRow><TableHead>Account</TableHead><TableHead>Flag</TableHead><TableHead>Note</TableHead><TableHead>By</TableHead><TableHead>Source</TableHead></TableRow></TableHeader>
              <TableBody>
                {flags.open.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell className="text-sm"><a className="hover:underline" href={`/accounts/${f.id}`}>{f.name ?? f.domain}</a></TableCell>
                    <TableCell><Badge variant={f.rep_flag === "bad_fit" ? "destructive" : "warning"}>{REP_FLAG_LABEL[f.rep_flag as RepFlag] ?? f.rep_flag}</Badge></TableCell>
                    <TableCell className="max-w-xs text-sm">{f.rep_flag_note ?? "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{f.rep_flag_by} · {day(f.rep_flag_at)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{f.tam_source ?? "TAM sheet"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Read API keys</CardTitle><CardDescription>Create with npm run admin -- keys create --name &lt;who&gt; --by &lt;you&gt;. Keys can only read and file refresh requests.</CardDescription></CardHeader>
        <CardContent className="space-y-1 text-sm">
          {keys.length === 0 ? <p className="text-muted-foreground">No keys yet.</p> : keys.map((k) => <div key={k.id}>{k.name} · {k.key_prefix}… · by {k.created_by} · {day(k.created_at)} {k.revoked_at ? <Badge variant="outline">revoked</Badge> : null}</div>)}
        </CardContent>
      </Card>
    </div>
  );
}
