import Link from "next/link";
import { Suspense } from "react";
import { ArrowRight, ExternalLink, TriangleAlert } from "lucide-react";
import { getTeamDb } from "@app/core";
import { TOP_CONTACT_COOLDOWN_DAYS, TOP_ECOM_REVENUE_MAX, TOP_EMPLOYEES_MAX, TOP_MIN_INTENT, TOP_REASONS, TOP_REVENUE_MAX, bestContacts, topFilters, topReasonCounts, whyNowLastRun, type TopContact } from "@app/core/tam/priority";
import { hubspotRecordUrl } from "@app/core/tam/hubspot";
import { filtersToParams, searchAccounts } from "@app/core/tam/query";
import { whyNow, type WhyNowRow } from "@app/core/tam/why-now";

import { DownloadDialog } from "@/components/download-dialog";
import { LinkedInButton } from "@/components/outreach-actions";
import { TableSkeleton } from "@/components/page-skeletons";
import { WhyNowBadges } from "@/components/why-now-badges";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usd } from "@/lib/format";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

// The go-to list for AEs, BDRs and GTM engineering: every account nobody is working that has a
// reason to reach out now, ranked, with the reasons. Like the daily top 10, but every account, not just today's new ones.
// The definition lives in core/tam/priority.ts (topFilters); the rank is the stored why-now score.

const PAGE_SIZE = 50;
const SEGMENTS = [["", "All"], ["ecommerce", "E-commerce"], ["saas", "SaaS"]] as const;

type SP = { segment?: string; reason?: string; contacted?: string; page?: string };

function state(sp: SP) {
  const segment: "ecommerce" | "saas" | undefined = sp.segment === "ecommerce" || sp.segment === "saas" ? sp.segment : undefined;
  const reason: string | undefined = TOP_REASONS.some((r) => r.key === sp.reason) ? sp.reason : undefined;
  const includeContacted = sp.contacted === "1";
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  return { segment, reason, includeContacted, page };
}

function href(s: ReturnType<typeof state>, patch: Partial<ReturnType<typeof state>>) {
  const n = { ...s, page: 1, ...patch };
  const p = new URLSearchParams();
  if (n.segment) p.set("segment", n.segment);
  if (n.reason) p.set("reason", n.reason);
  if (n.includeContacted) p.set("contacted", "1");
  if (n.page > 1) p.set("page", String(n.page));
  const qs = p.toString();
  return `/top${qs ? `?${qs}` : ""}`;
}

function ago(v: Date | string | null | undefined): string {
  if (!v) return "Never";
  const d = Math.floor((Date.now() - new Date(v).getTime()) / 86400000);
  return d <= 0 ? "Today" : d === 1 ? "Yesterday" : d < 60 ? `${d}d ago` : `${Math.round(d / 30)} mo ago`;
}

export default async function TopAccountsPage({ searchParams }: { searchParams: SP }) {
  const s = state(searchParams);
  const lastRun = await whyNowLastRun(getTeamDb());
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Top accounts</h1>
        <p className="text-sm text-muted-foreground">
          Every account nobody is working that has a reason to reach out now, strongest first. Unclaimed means no AE owns it in
          HubSpot and nobody has logged a touch in {TOP_CONTACT_COOLDOWN_DAYS} days. Customers, open deals, churned, disqualified and
          competitors are hidden, and so are companies over {usd(TOP_REVENUE_MAX)} ({usd(TOP_ECOM_REVENUE_MAX)} for e-commerce) or {TOP_EMPLOYEES_MAX.toLocaleString()} employees. To make the list, an account needs {TOP_MIN_INTENT}+
          intent points: one strong signal (a pricing or demo page view, a competitor renewal due, a new key hire) or a few
          smaller ones. The score adds up the reasons shown on each row; ties go to our best-fit size (e-commerce $5–75M, SaaS $10–200M).
        </p>
        <p className="text-xs text-muted-foreground">
          {lastRun ? `Scores refreshed ${new Date(lastRun.at).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })} ET. ` : "Scores haven't been computed yet. "}
          They update after the morning HubSpot, website and new-account jobs run.
        </p>
      </div>
      <Suspense key={JSON.stringify(s)} fallback={<TableSkeleton rows={12} withChips />}>
        <TopResults s={s} />
      </Suspense>
    </div>
  );
}

async function TopResults({ s }: { s: ReturnType<typeof state> }) {
  const db = getTeamDb();
  const filters = topFilters({ segment: s.segment, reason: s.reason ? [s.reason] : undefined, includeContacted: s.includeContacted });
  const base = topFilters({ segment: s.segment, includeContacted: s.includeContacted });
  let data: Awaited<ReturnType<typeof searchAccounts>> | null = null;
  let counts: Record<string, number> = {};
  let error: string | null = null;
  try {
    [data, counts] = await Promise.all([searchAccounts(db, filters, s.page, PAGE_SIZE), topReasonCounts(db, base)]);
  } catch (e) {
    error = e instanceof Error ? e.message : "database unreachable";
  }
  if (error || !data) {
    return (
      <Alert variant="destructive">
        <TriangleAlert className="h-4 w-4" />
        <AlertTitle>Couldn&apos;t load the list</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  const contacts = await bestContacts(db, data.rows.map((r) => String(r.id))).catch(() => new Map<string, TopContact>());
  const qs = filtersToParams(filters).toString();
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  const now = Date.now();
  const allCount = Object.keys(counts).length ? null : 0;

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {SEGMENTS.map(([v, label]) => (
            <Button key={v} size="sm" variant={(s.segment ?? "") === v ? "default" : "outline"} asChild>
              <Link href={href(s, { segment: (v || undefined) as typeof s.segment })}>{label}</Link>
            </Button>
          ))}
          <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          <Button size="sm" variant={s.includeContacted ? "default" : "outline"} asChild>
            <Link href={href(s, { includeContacted: !s.includeContacted })}>
              {s.includeContacted ? `Including contacted in last ${TOP_CONTACT_COOLDOWN_DAYS}d` : `Show contacted in last ${TOP_CONTACT_COOLDOWN_DAYS}d too`}
            </Link>
          </Button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Link href={href(s, { reason: undefined })}>
            <Badge variant={s.reason ? "outline" : "default"} className="cursor-pointer">Any reason</Badge>
          </Link>
          {TOP_REASONS.filter((r) => counts[r.key]).map((r) => (
            <Link key={r.key} href={href(s, { reason: s.reason === r.key ? undefined : r.key })}>
              <Badge variant={s.reason === r.key ? "default" : "outline"} className="cursor-pointer">
                {r.label} <span className="ml-1 tabular-nums opacity-70">{counts[r.key].toLocaleString()}</span>
              </Badge>
            </Link>
          ))}
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 pb-3 md:flex-row md:items-start md:justify-between">
          <div className="space-y-1">
            <CardTitle className="text-base">{data.total.toLocaleString()} accounts</CardTitle>
            <CardDescription>
              {s.reason ? `With "${TOP_REASONS.find((r) => r.key === s.reason)?.label}". ` : ""}
              Page {data.page} of {pages}. Click an account for its brief, contacts and website visits.
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link href={`/?${qs}`}>Open in Accounts to filter further <ArrowRight /></Link>
            </Button>
            <DownloadDialog qs={qs} play="top-accounts" count={data.total} defaultFormat="sequence" size="sm" viewHref={`/?${qs}`} />
          </div>
        </CardHeader>
        <CardContent>
          {data.rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {allCount === 0 && !s.reason
                ? "No scores yet. They are computed after the next daily job run."
                : "No unclaimed accounts match. Try another reason or segment."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10 text-right">#</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead>Why now</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                  <TableHead>Reach first</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Last touch</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((r, i) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-right align-top tabular-nums text-muted-foreground">{(data.page - 1) * PAGE_SIZE + i + 1}</TableCell>
                    <TableCell className="min-w-48 align-top">
                      <Link href={`/accounts/${r.id}`} className="font-medium hover:underline">{r.name ?? r.domain}</Link>
                      <div className="text-xs text-muted-foreground">{r.domain}</div>
                      {bestFit(r) && <Badge variant="secondary" className="mt-1">Best-fit size</Badge>}
                      <div className="text-xs text-muted-foreground">
                        {[r.tam_segment === "ecommerce" ? "E-com" : r.tam_segment === "saas" ? "SaaS" : null, r.ecom_subsegment, r.revenue_annual_usd ? usd(r.revenue_annual_usd) : r.revenue_range, r.hq_state]
                          .filter(Boolean).join(" · ")}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-md align-top">
                      <WhyNowBadges tags={whyNow(r as unknown as WhyNowRow, now)} max={5} />
                    </TableCell>
                    <TableCell className="text-right align-top">
                      <span className="font-semibold tabular-nums">{r.why_now_score ?? 0}</span>
                    </TableCell>
                    <TableCell className="min-w-44 align-top">
                      <ContactCell c={contacts.get(String(r.id))} accountId={String(r.id)} company={r.name ?? r.domain} />
                    </TableCell>
                    <TableCell className="align-top text-sm">
                      {r.owner_name ?? <span className="text-muted-foreground">Unowned</span>}
                    </TableCell>
                    <TableCell className={cn("align-top text-sm", !r.crm_last_contacted && "text-muted-foreground")}>{ago(r.crm_last_contacted)}</TableCell>
                    <TableCell className="align-top">
                      {r.crm_company_id && hubspotRecordUrl(r.crm_company_id) ? (
                        <a href={hubspotRecordUrl(r.crm_company_id)!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline">
                          HubSpot <ExternalLink className="size-3" />
                        </a>
                      ) : (
                        <span className="text-xs text-muted-foreground">{r.crm_company_id ? "In HubSpot" : "Not in HubSpot"}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {pages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm">
              {data.page > 1 ? <Link className="hover:underline" href={href(s, { page: data.page - 1 })}>← Previous</Link> : <span />}
              {data.page < pages ? <Link className="hover:underline" href={href(s, { page: data.page + 1 })}>Next →</Link> : <span />}
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function bestFit(r: { tam_segment: string | null; revenue_sort: string | number | null }): boolean {
  const rev = Number(r.revenue_sort ?? NaN); // same rule as query.ts BEST_FIT_SIZE
  return r.tam_segment === "ecommerce" ? rev >= 5e6 && rev <= 75e6 : r.tam_segment === "saas" ? rev >= 10e6 && rev <= 200e6 : false;
}

const EMAIL_BADGE: Record<string, { label: string; variant: "success" | "warning" | "destructive" | "outline" }> = {
  valid: { label: "verified", variant: "success" },
  catch_all: { label: "catch-all", variant: "warning" },
  unknown: { label: "unconfirmed", variant: "outline" },
  invalid: { label: "bounces", variant: "destructive" },
  disposable: { label: "bounces", variant: "destructive" },
};

function ContactCell({ c, accountId, company }: { c?: TopContact; accountId: string; company?: string | null }) {
  if (!c) {
    return <Link href={`/accounts/${accountId}`} className="text-xs text-muted-foreground hover:underline">No contacts yet · find them</Link>;
  }
  const badge = c.work_email ? EMAIL_BADGE[c.email_status ?? ""] ?? { label: "unchecked", variant: "outline" as const } : null;
  const started = c.employment_start && Date.now() - new Date(c.employment_start).getTime() <= 120 * 86400000;
  return (
    <div className="space-y-0.5 text-sm">
      <div className="font-medium">
        {c.full_name ?? "Unnamed"}
      </div>
      {c.title && <div className="text-xs text-muted-foreground">{c.title}{started ? " · new in role" : ""}</div>}
      {c.work_email ? (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <span className="break-all">{c.work_email}</span>
          {badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">No email</div>
      )}
      {c.full_name && (
        <div className="pt-1">
          <LinkedInButton name={c.full_name} company={company ?? null} url={c.linkedin_url} />
        </div>
      )}
      {c.more > 0 && <Link href={`/accounts/${accountId}`} className="text-xs text-muted-foreground hover:underline">+{c.more} more</Link>}
    </div>
  );
}
