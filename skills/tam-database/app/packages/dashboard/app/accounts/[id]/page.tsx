import Link from "next/link";
import { notFound } from "next/navigation";
import { CircleAlert, CircleCheck, Clock, LoaderCircle, Sparkles } from "lucide-react";
import { getTeamDb } from "@app/core";
import { CRM_STAGE_LABEL } from "@app/core/tam/crm-lifecycle";
import type { Provenance } from "@app/core/db/types";
import { PER_REQUEST_CAP_USD, type StepResult } from "@app/core/tam/account-requests";
import { competitors } from "@app/core/tam/company";
import { COLUMN_FIELDS, COMPETITORS, FIELD_BY_KEY } from "@app/core/tam/fields";
import { getAccountDetail } from "@app/core/tam/query";
import { buildBrief, type BriefAccount } from "@app/core/tam/brief";
import { proofFor } from "@app/core/tam/proof";
import { knownTool, nextRenewal, whyNow, type WhyNowRow } from "@app/core/tam/why-now";

import { enrichAccountAction } from "@/app/actions";
import { AccountFlag } from "@/components/account-flag";
import { AccountLinks } from "@/components/account-links";
import { AccountSignals } from "@/components/account-signals";
import { AutoRefresh } from "@/components/auto-refresh";
import { BriefCard } from "@/components/brief-card";
import { LinkedInButton } from "@/components/outreach-actions";
import { ReachOutCard } from "@/components/reach-out-card";
import { WebsiteActivity } from "@/components/website-activity";
import { WhyNowBadges } from "@/components/why-now-badges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { basisLabel, day, display, isStale, thousands, usd } from "@/lib/format";
import { safeHref } from "@/lib/safe-href";

export const dynamic = "force-dynamic";

const GROUP_ORDER = ["identity", "classification", "firmographics", "store", "signals", "international", "saas", "crm"] as const;
const STALE_RUN_MS = 15 * 60 * 1000;

function hasValue(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object" && !(v instanceof Date)) return Object.keys(v as object).length > 0;
  return true;
}

const cents = (n: number) => (n < 0.01 ? `${(n * 100).toFixed(2)}¢` : `$${n.toFixed(2)}`);

type RequestResult = { reply?: string; steps?: StepResult[]; changed?: { field: string; label: string; value: unknown }[] };
type ResearchAnswer = { question: string; answer: string; citations?: { url: string; title: string | null }[] };

function RequestStatus({ status }: { status: string }) {
  switch (status) {
    case "queued":
    case "running":
      return <Badge variant="secondary" className="gap-1"><LoaderCircle className="h-3 w-3 animate-spin" />Working</Badge>;
    case "done":
      return <Badge variant="success" className="gap-1"><CircleCheck className="h-3 w-3" />Done</Badge>;
    case "partial":
      return <Badge variant="warning" className="gap-1"><CircleAlert className="h-3 w-3" />Partly done</Badge>;
    case "interrupted":
      return <Badge variant="outline" className="gap-1"><Clock className="h-3 w-3" />Interrupted</Badge>;
    case "failed":
      return <Badge variant="destructive">Failed</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

export default async function AccountPage({ params }: { params: { id: string } }) {
  const detail = await getAccountDetail(getTeamDb(), params.id);
  if (!detail) notFound();
  const { account: a, observations, runs, requests, contacts, activity, recent } = detail;
  const prov = (a.provenance ?? {}) as Record<string, Provenance>;
  const bestObs = new Set(Object.values(prov).map((p) => String(p.obs)));
  const now = Date.now();
  const tech = (a.competitor_tech ?? {}) as Record<string, string>;
  const techEvidence = observations.filter((o) => o.field_key.startsWith("tech_"));
  const checkedTech = COMPETITORS.filter((c) => tech[c]);
  const whyNowInput = { ...a, ...(activity?.quality === "ok" ? activity : {}), next_renewal: nextRenewal(a, now) } as WhyNowRow;
  const reasons = whyNow(whyNowInput, now);
  const brief = buildBrief(whyNowInput as BriefAccount, { contacts, tags: reasons, now });
  const proof = a.crm_lifecycle === "customer" ? null : proofFor({ ...a, tool: knownTool(a) });

  const fields = GROUP_ORDER.flatMap((g) => COLUMN_FIELDS.filter((f) => f.group === g)).filter((f) => hasValue((a as Record<string, unknown>)[f.column]));

  const research: (ResearchAnswer & { at: Date; id: string })[] = [];
  const seenQ = new Set<string>();
  for (const o of [...observations].filter((o) => o.field_key === "research_answer" && o.status === "active").sort((x, y) => y.observed_at.getTime() - x.observed_at.getTime())) {
    const v = o.value as ResearchAnswer;
    if (!v?.answer || seenQ.has(v.question)) continue;
    seenQ.add(v.question);
    research.push({ ...v, at: o.observed_at, id: o.id });
  }

  const shownRequests = requests.map((r) => ({
    ...r,
    shownStatus: ["queued", "running"].includes(r.status) && now - (r.started_at ?? r.created_at).getTime() > STALE_RUN_MS ? "interrupted" : r.status,
  }));
  const working = shownRequests.some((r) => r.shownStatus === "queued" || r.shownStatus === "running");

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
      {working && <AutoRefresh />}
      <div className="flex flex-col gap-1">
        <Link href="/" className="text-sm text-muted-foreground hover:underline">← Accounts</Link>
        <h1 className="text-2xl font-semibold tracking-tight">{a.name ?? a.domain}</h1>
        {a.crm_lifecycle && (
          <div><Badge variant={a.crm_lifecycle === "customer" ? "success" : a.crm_lifecycle === "prospect" || a.crm_lifecycle === "pipeline" ? "warning" : "outline"}>HubSpot: {CRM_STAGE_LABEL.get(a.crm_lifecycle) ?? a.crm_lifecycle}</Badge></div>
        )}
        {reasons.length > 0 && <WhyNowBadges tags={reasons} max={8} />}
        {a.tam_status !== "active" && (
          <div><Badge variant={a.tam_status === "candidate" ? "warning" : "destructive"}>{a.tam_status === "candidate" ? "Factors candidate — awaiting review, not in the TAM yet" : a.tam_status === "alias" ? "Subdomain of a brand that is in the TAM" : "Rejected — not in the TAM"}</Badge></div>
        )}
        <p className="text-sm text-muted-foreground">
          {a.domain} · account #{a.id}
          {a.hosted_store ? " · hosted store subdomain" : ""} · last changed {day(a.updated_at)}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          <ReachOutCard brief={brief} company={a.name ?? a.domain} proof={proof} />
          <BriefCard brief={brief} />
          <AccountSignals a={a} />
          {activity && <WebsiteActivity activity={activity} recent={recent} />}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Current values</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Field</TableHead>
                    <TableHead>Value</TableHead>
                    <TableHead>Source · date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {fields.map((f) => {
                    const v = (a as Record<string, unknown>)[f.column];
                    const p = prov[f.key];
                    const stale = isStale(f.key, p, now);
                    const expired = p?.exp && Date.parse(p.exp) < now;
                    return (
                      <TableRow key={f.key}>
                        <TableCell className="text-sm" title={f.meaning}>{f.label}</TableCell>
                        <TableCell className="text-sm">
                          {f.key === "revenue_annual_usd" ? usd(v as string) : f.key === "instagram_followers" ? thousands(v as string) : display(v)}
                          {f.kind === "estimate" ? <span className="ml-1 text-xs text-muted-foreground">(est.)</span> : null}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {p ? (
                            <>
                              {p.src} · {basisLabel(p.basis)} {p.event ?? p.at.slice(0, 10)}
                              {p.basis === "source_reported" && !p.event ? " · no event date" : ""}
                              {expired ? <Badge variant="warning" className="ml-1">expired {p.exp!.slice(0, 10)}</Badge> : null}
                              {stale && !expired ? <Badge variant="warning" className="ml-1">stale</Badge> : null}
                              {p.kind === "manual" ? <Badge variant="success" className="ml-1">manual</Badge> : null}
                            </>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {contacts.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Contacts</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Title</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>LinkedIn</TableHead>
                      <TableHead>Found</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {contacts.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell className="text-sm font-medium">
                          {c.full_name ?? "Unnamed"}
                        </TableCell>
                        <TableCell className="text-sm">{c.title ?? "—"}</TableCell>
                        <TableCell className="text-sm">
                          {c.work_email ?? <span className="text-muted-foreground">—</span>}
                          {c.work_email && c.email_status ? <span className="ml-1 text-xs text-muted-foreground">({c.email_status})</span> : null}
                        </TableCell>
                        <TableCell>
                          {c.full_name ? <LinkedInButton name={c.full_name} company={a.name ?? a.domain} url={c.linkedin_url} /> : null}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{day(c.updated_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {research.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Research</CardTitle>
                <CardDescription>Check the source before quoting it.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {research.map((r, i) => (
                  <div key={r.id} className="flex flex-col gap-2">
                    {i > 0 && <Separator className="mb-2" />}
                    <p className="text-xs font-medium text-muted-foreground">{r.question} · {day(r.at)}</p>
                    <p className="whitespace-pre-line text-sm">{r.answer}</p>
                    {r.citations?.length ? (
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                        {r.citations.filter((c) => safeHref(c.url)).map((c) => (
                          <a key={c.url} href={safeHref(c.url)} target="_blank" rel="noreferrer" className="max-w-[16rem] truncate text-muted-foreground hover:text-foreground hover:underline">{c.title || c.url.replace(/^https?:\/\/(www\.)?/, "")}</a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>

        <div className="flex flex-col gap-4">
          <AccountLinks account={a} />
          <AccountFlag a={a} />

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base"><Sparkles className="h-4 w-4" />Enrich further</CardTitle>
              <CardDescription>Ask anything about this account. Free sources first, capped at {cents(PER_REQUEST_CAP_USD)}.</CardDescription>
            </CardHeader>
            <CardContent>
              <form action={enrichAccountAction} className="space-y-3">
                <input type="hidden" name="account_id" value={a.id} />
                <Textarea name="request" rows={3} required minLength={3} maxLength={1000} disabled={working} placeholder={`e.g. Who runs marketing there? · What's their revenue? · Do they use ${competitors()[0]?.name ?? "a competitor"}? · Did they raise money recently?`} />
                <Button type="submit" disabled={working} className="w-full">{working ? "Working…" : "Enrich"}</Button>
              </form>

              {shownRequests.length > 0 && (
                <ul className="mt-4 flex flex-col gap-3">
                  {shownRequests.map((r) => {
                    const res = (r.result ?? {}) as RequestResult;
                    return (
                      <li key={r.id} className="rounded-md border p-3 text-sm">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-medium leading-snug">{r.request_text ?? `Refresh: ${r.fields.join(", ")}`}</p>
                          <RequestStatus status={r.shownStatus} />
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {r.requested_by} · {day(r.created_at)}
                          {r.cost_usd !== null ? ` · cost ${cents(Number(r.cost_usd))}` : ""}
                        </p>
                        {res.reply ? <p className="mt-2 text-xs text-muted-foreground">{res.reply}</p> : null}
                        {res.steps?.length ? (
                          <ul className="mt-2 flex flex-col gap-1.5 text-xs">
                            {res.steps.map((s, i) => (
                              <li key={i}>
                                <span className="font-medium">{s.step}</span>
                                <span className="text-muted-foreground">
                                  {" · "}
                                  {s.status === "done" ? (s.costUsd > 0 ? cents(s.costUsd) : "free") : s.status.replace("_", " ")}
                                </span>
                                {s.found.map((f, j) => <div key={j} className="truncate pl-2 text-muted-foreground" title={f}>{f}</div>)}
                                {s.note ? <div className="pl-2 text-muted-foreground">{s.note}</div> : null}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {res.changed?.length ? (
                          <p className="mt-2 text-xs">
                            <span className="font-medium">Updated: </span>
                            <span className="text-muted-foreground">{res.changed.map((c) => (c.field === "revenue_annual_usd" ? `${c.label} ${usd(c.value as number)}` : c.label)).join(", ")}</span>
                          </p>
                        ) : r.status === "done" || r.status === "partial" ? (
                          <p className="mt-2 text-xs text-muted-foreground">No account fields changed.</p>
                        ) : null}
                        {r.error ? <p className="mt-2 text-xs text-destructive">{r.error}</p> : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          {checkedTech.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Competitor technology</CardTitle>
                <CardDescription>From site scans only. Not detected ≠ not used.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {checkedTech.map((c) => (
                  <div key={c} className="flex items-center justify-between">
                    <span className="capitalize">{c}</span>
                    <Badge variant={tech[c] === "confirmed" ? "destructive" : tech[c] === "likely" ? "warning" : tech[c] === "conflicting" ? "secondary" : "outline"}>{tech[c]}</Badge>
                  </div>
                ))}
                {techEvidence.length > 0 && <p className="pt-2 text-xs text-muted-foreground">Evidence: {techEvidence.map((o) => `${o.field_key.slice(5)} ← ${o.method} (${day(o.observed_at)})`).join("; ")}</p>}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Evidence &amp; history</CardTitle>
          <CardDescription>✓ = value in use.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead />
                <TableHead>Field</TableHead>
                <TableHead>Value</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Observed</TableHead>
                <TableHead>Event date</TableHead>
                <TableHead>Method / confidence</TableHead>
                <TableHead>Reference</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {observations.map((o) => (
                <TableRow key={o.id}>
                  <TableCell>{bestObs.has(String(o.id)) ? "✓" : ""}</TableCell>
                  <TableCell className="text-xs">{FIELD_BY_KEY.get(o.field_key)?.label ?? o.field_key}</TableCell>
                  <TableCell className="max-w-xs truncate text-xs">{display(o.value)}</TableCell>
                  <TableCell className="text-xs">{o.source_name} <span className="text-muted-foreground">({o.source_kind})</span></TableCell>
                  <TableCell className="text-xs tabular-nums">{day(o.observed_at)}</TableCell>
                  <TableCell className="text-xs tabular-nums">{o.event_date ? day(o.event_date) : o.date_basis === "source_reported" ? "unknown" : "—"}</TableCell>
                  <TableCell className="text-xs">{[o.method, o.confidence].filter(Boolean).join(" · ") || "—"}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {safeHref(o.source_url) ? <a className="hover:underline" href={safeHref(o.source_url)} target="_blank" rel="noreferrer">link</a> : o.import_id ? `import #${o.import_id} row ${o.row_number}` : o.run_id ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {runs.length > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              Enrichment runs: {runs.map((r) => `${r.adapter} ${r.status} ${day(r.finished_at ?? r.created_at)}`).join(" · ")}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
