import Link from "next/link";
import { sql } from "kysely";
import { getDb } from "@app/core";
import { factorsAccountUrl } from "@app/core/tam/factors";

import { reviewCandidateAction } from "@/app/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isAdmin } from "@/lib/admin";
import { day, thousands, usd } from "@/lib/format";
import { domainHref, safeHref } from "@/lib/safe-href";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

type Visit = { web_sessions_90d?: number; app_sessions_30d?: number; forms_90d?: number; last_high_intent_at?: string | null };
type RunReport = { finishedAt?: string; ingested: { day: string }[]; journey: { attempted: number; ok: number; none: number; throttled: boolean; skippedForCap: number }; gate?: { candidates: number; rejected: number; noise: number; waiting: number; apolloCalls: number; apolloUsd: number; notes: string[] }; notes: string[] };

/**
 * New accounts log. Every company a discovery source found that wasn't in the TAM and passed the
 * shared ICP gate (factors-gate.ts qualify()). With auto-add on they're already
 * in the TAM and this is the audit log: Remove takes a miss back out for good.
 *
 * Joins prospect_candidates on domain only: an OR on account_id forced a nested loop over every
 * candidate (32s on 2.8K adds × 31K candidates), and no candidate matches by id without domain.
 */
const SOURCES = [
  { key: "storeleads", tam: "Store Leads new store", label: "Store Leads new store", rejected: "storeleads_new" },
  { key: "factors", tam: "Factors website visit", label: "Factors visit", rejected: "Factors visit" },
  { key: "funding", tam: "Funding announcement", label: "Funding round", rejected: "funding" },
  { key: "hubspot", tam: "HubSpot company (not in TAM sheet)", label: "HubSpot", rejected: "hubspot" },
  { key: "sales_call", tam: "Sales call (not in TAM sheet)", label: "Sales call", rejected: "sales_call" },
] as const;
const LABEL_BY_TAM = Object.fromEntries(SOURCES.map((s) => [s.tam, s.label]));
const LABEL_BY_REJECTED = Object.fromEntries(SOURCES.map((s) => [s.rejected, s.label]));
const PAGE_SIZE = 100;
const SOCIAL: Record<string, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", pinterest: "Pinterest", twitter: "X", facebook: "Facebook" };

export default async function FactorsPage({ searchParams }: { searchParams: { done?: string; source?: string; page?: string } }) {
  // Anyone can see what was added and why; removing an account needs the admin key.
  const admin = isAdmin();
  const db = getDb();
  const source = SOURCES.find((s) => s.key === searchParams.source);
  const tamSources = source ? [source.tam] : SOURCES.map((s) => s.tam);
  const page = Math.max(1, Number(searchParams.page ?? 1) || 1);
  const allSources = sql.join(SOURCES.map((s) => sql`${s.tam}`));
  const added = sql`coalesce(f.gate_checked_at, p.gate_checked_at)`;

  const [rows, daily, rejected, counts, days, lastRun, autoAdd] = await Promise.all([
    sql<{ domain: string; account_id: string; status: string; source: string; name: string | null; segment: string | null; reason: string | null; checked: Date | null; added_day: string | null; revenue: string | null; country: string | null; web_last_visit: Date | null; instagram_followers: string | null; linkedin_url: string | null; visit: Visit | null; platform: string | null; category: string | null; first_seen: string | null; round: string | null; amount: string | null; announced: string | null; news: string | null; news_url: string | null; employees: string | null; scale: { visits: number | null; followers: Record<string, number>; passed_by: string | null } | null }>`
      select a.domain, a.id as account_id, a.tam_status as status, a.tam_source as source, a.name,
        coalesce(f.gate_segment, p.gate_segment) as segment, coalesce(f.gate_reason, p.gate_reason) as reason,
        ${added} as checked, to_char(${added} at time zone 'America/New_York', 'YYYY-MM-DD') as added_day,
        a.revenue_annual_usd as revenue, a.hq_country as country, f.web_last_visit, a.instagram_followers, a.linkedin_url,
        e->'visit' as visit, e->'store'->>'platform' as platform, e->'store'->'categories'->>0 as category,
        e->'source'->>'first_seen_on_platform' as first_seen, e->'source'->>'round' as round, e->'source'->>'amount' as amount,
        e->'source'->>'announced' as announced, e->'source'->>'source' as news, e->'source'->>'url' as news_url,
        e->'firmographics'->>'employees' as employees, e->'scale' as scale
      from accounts a
      left join factors_domains f on f.account_id = a.id
      left join prospect_candidates p on p.domain = a.domain
      cross join lateral (select coalesce(f.gate_evidence, p.gate_evidence) as e) ev
      where a.tam_source in (${sql.join(tamSources)}) and a.tam_status in ('candidate', 'active')
      order by ${added} desc nulls last, a.domain limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`.execute(db).then((r) => r.rows),
    sql<{ d: string | null; source: string; n: number }>`
      select to_char(${added} at time zone 'America/New_York', 'YYYY-MM-DD') as d, a.tam_source as source, count(*)::int as n
      from accounts a
      left join factors_domains f on f.account_id = a.id
      left join prospect_candidates p on p.domain = a.domain
      where a.tam_source in (${allSources}) and a.tam_status in ('candidate', 'active')
      group by 1, 2 order by 1 desc nulls last`.execute(db).then((r) => r.rows),
    sql<{ domain: string; reason: string | null; segment: string | null; checked: Date; source: string }>`
      select * from (
        select domain, gate_reason as reason, gate_segment as segment, gate_checked_at as checked, 'Factors visit' as source from factors_domains where gate_status = 'rejected'
        union all
        select domain, gate_reason, gate_segment, gate_checked_at, source from prospect_candidates where gate_status = 'rejected'
      ) x order by checked desc nulls last limit 150`.execute(db).then((r) => r.rows),
    sql<{ gate_status: string; n: number }>`select gate_status, count(*)::int as n from (select gate_status from factors_domains union all select gate_status from prospect_candidates) x group by 1`.execute(db).then((r) => r.rows),
    sql<{ last: string | null; n: number }>`select to_char(max(day), 'YYYY-MM-DD') as last, count(*)::int as n from factors_report_days`.execute(db).then((r) => r.rows[0]),
    db.selectFrom("app_settings").select("value").where("key", "=", "factors_last_run").executeTakeFirst(),
    db.selectFrom("app_settings").select("value").where("key", "=", "factors_auto_add").executeTakeFirst().then((r) => r?.value === true),
  ]);
  const n = Object.fromEntries(counts.map((c) => [c.gate_status, c.n]));
  const run = lastRun?.value as RunReport | undefined;

  // Daily log: one row per ET day, a column per source.
  const bySource: Record<string, number> = {};
  const byDay = new Map<string, Record<string, number>>();
  for (const r of daily) {
    bySource[r.source] = (bySource[r.source] ?? 0) + r.n;
    const k = r.d ?? "—";
    byDay.set(k, { ...byDay.get(k), [r.source]: r.n });
  }
  const total = Object.values(bySource).reduce((a, b) => a + b, 0);
  const filtered = source ? bySource[source.tam] ?? 0 : total;
  const pages = Math.max(1, Math.ceil(filtered / PAGE_SIZE));
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const addedToday = Object.values(byDay.get(today) ?? {}).reduce((a, b) => a + b, 0);
  const link = (p: { source?: string; page?: number }) => {
    const q = new URLSearchParams();
    if (p.source) q.set("source", p.source);
    if (p.page && p.page > 1) q.set("page", String(p.page));
    const s = q.toString();
    return s ? `/factors?${s}` : "/factors";
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">New accounts</h1>
        <p className="text-sm text-muted-foreground">
          Companies found automatically that weren&apos;t in the TAM and passed the ICP gate: $1M–$1B revenue in any country (for SaaS, a raise in the last 12 months or 15+
          employees also counts), and a proven online store (Store Leads, with a real cart) or software company (homepage + HubSpot/Apollo). New Store Leads stores must also be in the US or
          Canada and show 10K+ visits a month or 5K+ followers on any network, since Store Leads&apos; sales estimate is traffic-based. Sources: Factors website
          visits (daily), new Shopify/BigCommerce stores in Store Leads (daily, plus a weekly look back for stores that grew), startup funding announcements (daily) and HubSpot companies missing from the TAM sheet (weekly).{" "}
          {autoAdd ? "Auto-add is on: they're already in the TAM. Remove a miss with a reason so the rules can learn." : "Auto-add is off: approve to add to the TAM, or reject with a reason."}
          {!admin && <> Removing an account needs the admin key (<Link className="underline" href="/admin">sign in</Link>).</>}
        </p>
      </div>
      {searchParams.done && <Badge variant="success" className="w-fit">{searchParams.done}</Badge>}

      <div className="grid gap-4 md:grid-cols-4">
        <Card><CardHeader className="pb-2"><CardDescription>Added, all time</CardDescription><CardTitle className="text-3xl tabular-nums">{total.toLocaleString()}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Added today (ET)</CardDescription><CardTitle className="text-3xl tabular-nums">{addedToday.toLocaleString()}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Rejected by the gate / noise / waiting</CardDescription><CardTitle className="text-3xl tabular-nums">{(n.rejected ?? 0).toLocaleString()} / {(n.noise ?? 0).toLocaleString()} / {(n.pending ?? 0).toLocaleString()}</CardTitle></CardHeader></Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Factors feed</CardDescription>
            <CardTitle className="text-base">{days.n} days · latest {days.last ?? "—"} · {(n.tam ?? 0).toLocaleString()} TAM accounts active</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {run ? <>Last run {day(run.finishedAt ?? null)}: {run.journey.ok} journeys synced{run.journey.skippedForCap ? `, ${run.journey.skippedForCap} left for tomorrow` : ""}{run.gate ? `; ${run.gate.apolloCalls} Apollo lookups ($${run.gate.apolloUsd.toFixed(2)})` : ""}{run.journey.throttled ? "; Factors throttled" : ""}</> : "No run yet"}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Daily log</CardTitle>
          <CardDescription>Accounts added per day (ET), by the source that found them.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow><TableHead>Day</TableHead>{SOURCES.map((s) => <TableHead key={s.key} className="text-right">{s.label}</TableHead>)}<TableHead className="text-right">Total</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {byDay.size === 0 ? (
                <TableRow><TableCell colSpan={SOURCES.length + 2} className="py-6 text-center text-sm text-muted-foreground">Nothing added yet.</TableCell></TableRow>
              ) : [...byDay].slice(0, 14).map(([d, c]) => (
                <TableRow key={d}>
                  <TableCell className="text-sm tabular-nums">{d}</TableCell>
                  {SOURCES.map((s) => <TableCell key={s.key} className="text-right tabular-nums text-sm">{c[s.tam] ? c[s.tam].toLocaleString() : <span className="text-muted-foreground">—</span>}</TableCell>)}
                  <TableCell className="text-right font-medium tabular-nums text-sm">{Object.values(c).reduce((a, b) => a + b, 0).toLocaleString()}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{autoAdd ? "Added accounts" : "Candidates"}</CardTitle>
          <CardDescription>{autoAdd ? "Newest first. Each one is in the TAM and every team list." : "Hidden from every team list until approved."}</CardDescription>
          <div className="flex flex-wrap gap-2 pt-2">
            {[{ key: undefined, label: "All", count: total }, ...SOURCES.map((s) => ({ key: s.key, label: s.label, count: bySource[s.tam] ?? 0 }))].map((s) => (
              <Link key={s.label} href={link({ source: s.key })} className={cn("rounded-md border px-2.5 py-1 text-xs", (source?.key ?? undefined) === s.key ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
                {s.label} <span className="tabular-nums opacity-70">{s.count.toLocaleString()}</span>
              </Link>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Company</TableHead>
                <TableHead>Signals</TableHead>
                <TableHead>Why it passed</TableHead>
                {admin && <TableHead className="w-[22rem]">Decision</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow><TableCell colSpan={admin ? 4 : 3} className="py-8 text-center text-sm text-muted-foreground">{autoAdd ? "Nothing added yet." : "Nothing to review."}</TableCell></TableRow>
              ) : rows.map((c, i) => {
                const v = c.visit ?? {};
                const dayHeader = i === 0 || rows[i - 1].added_day !== c.added_day;
                return [
                  dayHeader && (
                    <TableRow key={`day-${c.added_day}`} className="bg-muted/40 hover:bg-muted/40">
                      <TableCell colSpan={admin ? 4 : 3} className="py-1.5 text-xs font-medium text-muted-foreground">
                        Added {c.added_day ?? "—"}{c.added_day && byDay.get(c.added_day) ? ` · ${(source ? byDay.get(c.added_day)![source.tam] ?? 0 : Object.values(byDay.get(c.added_day)!).reduce((a, b) => a + b, 0)).toLocaleString()} accounts` : ""}
                      </TableCell>
                    </TableRow>
                  ),
                  <TableRow key={c.domain}>
                    <TableCell className="align-top">
                      <Link href={`/accounts/${c.account_id}`} className="font-medium hover:underline">{c.name ?? c.domain}</Link>
                      <div className="text-xs text-muted-foreground">
                        <a href={domainHref(c.domain)} target="_blank" rel="noreferrer" className="hover:underline">{c.domain}</a>
                        {safeHref(c.linkedin_url) && <> · <a href={safeHref(c.linkedin_url)} target="_blank" rel="noreferrer" className="hover:underline">LinkedIn</a></>}
                        {c.source === "Factors website visit" && <> · <a href={factorsAccountUrl(c.domain)} target="_blank" rel="noreferrer" className="hover:underline">Factors</a></>}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge variant="secondary">{LABEL_BY_TAM[c.source] ?? c.source}</Badge>
                        {c.segment && <Badge variant="outline">{c.segment}</Badge>}
                        {c.country && <Badge variant="outline">{c.country}</Badge>}
                        {c.status === "candidate" && <Badge variant="warning">awaiting review</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="align-top text-xs">
                      <ul className="space-y-0.5">
                        {c.revenue && <li><span className="text-muted-foreground">Revenue</span> {usd(c.revenue)}</li>}
                        {c.scale?.visits != null && <li><span className="text-muted-foreground">Traffic</span> {thousands(c.scale.visits)} visits/mo</li>}
                        {c.scale && Object.keys(c.scale.followers).length > 0 && <li><span className="text-muted-foreground">Following</span> {Object.entries(c.scale.followers).sort((a, b) => b[1] - a[1]).map(([t, f]) => `${SOCIAL[t] ?? t} ${thousands(f)}`).join(" · ")}</li>}
                        {c.platform && <li><span className="text-muted-foreground">Store</span> {c.platform}{c.first_seen ? `, first seen ${day(c.first_seen)}` : ""}</li>}
                        {c.category && <li><span className="text-muted-foreground">Category</span> {c.category.split("/").filter(Boolean).slice(-2).join(" › ")}</li>}
                        {c.round && <li><span className="text-muted-foreground">Raised</span> {c.round}{c.amount ? ` ${usd(c.amount)}` : ""}{c.announced ? ` · ${c.announced}` : ""}{safeHref(c.news_url) && <> · <a href={safeHref(c.news_url)} target="_blank" rel="noreferrer" className="underline">{c.news ?? "source"}</a></>}</li>}
                        {c.employees && <li><span className="text-muted-foreground">Employees</span> {Number(c.employees).toLocaleString()}</li>}
                        {c.source === "Factors website visit" && <li><span className="text-muted-foreground">Visits</span> {v.web_sessions_90d ?? 0} sessions (90d), last {day(c.web_last_visit)}{v.app_sessions_30d ? ` · app ${v.app_sessions_30d}` : ""}{v.forms_90d ? ` · ${v.forms_90d} forms` : ""}{v.last_high_intent_at ? " · high-intent page" : ""}</li>}
                        {c.instagram_followers && !c.scale?.followers.instagram && <li><span className="text-muted-foreground">Instagram</span> {thousands(c.instagram_followers)} followers</li>}
                      </ul>
                    </TableCell>
                    <TableCell className="max-w-sm align-top text-sm">{c.reason?.replace(/\s*\(auto-added\)$/, "")}</TableCell>
                    {admin && <TableCell className="align-top">
                      <form action={reviewCandidateAction} className="flex flex-col gap-2">
                        <input type="hidden" name="domain" value={c.domain} />
                        <Input name="note" placeholder={c.status === "active" ? "Why it doesn't belong (to remove)" : "Reason (needed to reject)"} className="h-8" />
                        <div className="flex gap-2">
                          {c.status === "candidate" && <Button type="submit" name="decision" value="approve" size="sm">Approve</Button>}
                          <Button type="submit" name="decision" value="reject" size="sm" variant="outline">{c.status === "active" ? "Remove from TAM" : "Reject"}</Button>
                        </div>
                      </form>
                    </TableCell>}
                  </TableRow>,
                ];
              })}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between pt-3 text-xs text-muted-foreground">
            {page > 1 ? <Link className="hover:underline" href={link({ source: source?.key, page: page - 1 })}>← Newer</Link> : <span />}
            <span>Page {page} of {pages.toLocaleString()} · {PAGE_SIZE} per page</span>
            {page < pages ? <Link className="hover:underline" href={link({ source: source?.key, page: page + 1 })}>Older →</Link> : <span />}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recently rejected by the gate</CardTitle>
          <CardDescription>Spot-check these for companies that should have passed. Automatic rejections are re-checked after 180 days.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow><TableHead>Domain</TableHead><TableHead>Source</TableHead><TableHead>Reason</TableHead><TableHead>Checked</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {rejected.map((r) => (
                <TableRow key={`${r.source}-${r.domain}`}>
                  <TableCell className="text-sm"><a href={domainHref(r.domain)} target="_blank" rel="noreferrer" className="hover:underline">{r.domain}</a></TableCell>
                  <TableCell className="text-xs">{LABEL_BY_REJECTED[r.source] ?? r.source}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{r.reason}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{day(r.checked)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
