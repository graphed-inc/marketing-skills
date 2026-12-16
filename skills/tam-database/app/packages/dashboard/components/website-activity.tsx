import { company, isOwnDomain } from "@app/core/tam/company";
import type { Selectable } from "kysely";
import type { FactorsDomainsTable } from "@app/core/db/types";
import { HIGH_INTENT, factorsAccountUrl } from "@app/core/tam/factors";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { day } from "@/lib/format";

type Activity = Selectable<FactorsDomainsTable>;
type Recent = { ts: Date; kind: string; surface: string; path: string | null; page_class: string; channel: string | null; seconds: string | null };

const PAGE_LABEL: Record<string, string> = {
  pricing: "Pricing", demo: "Demo", compare: "Comparison", compare_ad: "Comparison / pricing ad", signup: "Sign-up", product: "Product",
  integrations: "Integrations", solutions: "Solutions", customers: "Customers", prospect_guide: "Prospect guide", ads_lp: "Ad landing page",
  tools: "Free tools", content: "Guides & blog", partner: "Partners", home: "Home", not_intent: "Careers/legal", app: "App", other: "Other",
};
const TREND: Record<string, { label: string; variant: "success" | "secondary" | "warning" | "outline" }> = {
  new: { label: "New visitor", variant: "success" }, surging: { label: "Surging", variant: "success" }, steady: { label: "Active", variant: "secondary" },
  cooling: { label: "Cooling", variant: "warning" }, dark: { label: "Went dark", variant: "outline" },
};

function ago(v: Date | string | null): string {
  if (!v) return "—";
  const days = Math.floor((Date.now() - new Date(v).getTime()) / 86400000);
  return `${day(v)} (${days <= 0 ? "today" : days === 1 ? "yesterday" : `${days}d ago`})`;
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="space-y-0.5" title={hint}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-sm font-medium tabular-nums">{value}</p>
    </div>
  );
}

/** "www.example.com/pricing" → "/pricing" when the host is one of ours. */
function stripOwnHost(path: string): string {
  const m = /^([a-z0-9.-]+\.[a-z]{2,})(\/.*)?$/i.exec(path);
  return m && isOwnDomain(m[1]) ? (m[2] ?? "") : path;
}

/** Website vs product (app hosts in clients/company.json) activity for one account, from Factors. */
export function WebsiteActivity({ activity: f, recent }: { activity: Activity; recent: Recent[] }) {
  const pages = Object.entries((f.pages_30d ?? {}) as Record<string, number>).sort((a, b) => b[1] - a[1]);
  const trend = f.trend ? TREND[f.trend] : null;
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">Website activity</CardTitle>
          {trend && <Badge variant={trend.variant}>{trend.label}</Badge>}
          {f.quality !== "ok" && <Badge variant="destructive">{f.quality === "scraper" ? "Bot/scraper traffic — ignored" : "Internal traffic — ignored"}</Badge>}
        </div>
        <CardDescription>
          From Factors, matched by IP: a visitor can be anyone at the company.{" "}
          <a href={factorsAccountUrl(f.domain)} target="_blank" rel="noreferrer" className="hover:underline">Open in Factors ↗</a>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {f.journey_status !== "ok" ? (
          <p className="text-sm text-muted-foreground">
            {f.journey_status === "none" ? "Factors has no account journey for this domain yet." : "Activity history hasn't been fetched yet — it fills in on the next daily run."}
            {" "}Last seen in the Factors feed {day(f.last_seen)}.
          </p>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-4">
              <Stat label="First website visit" value={day(f.web_first_visit)} />
              <Stat label="Last website visit" value={ago(f.web_last_visit)} />
              <Stat label="Sessions (7d / 30d / 90d)" value={`${f.web_sessions_7d} / ${f.web_sessions_30d} / ${f.web_sessions_90d}`} />
              <Stat label="Active days (30d)" value={f.web_active_days_30d} />
              <Stat label="Last high-intent page" value={f.last_high_intent_at ? `${PAGE_LABEL[f.last_high_intent_class ?? ""] ?? f.last_high_intent_class} · ${day(f.last_high_intent_at)}` : "—"} hint="Pricing, demo, comparison, sign-up or any /ads page" />
              <Stat label="App (first / last)" value={f.app_last_seen ? `${day(f.app_first_seen)} → ${day(f.app_last_seen)}` : "Never"} hint={(company().app_hosts ?? []).join(", ") || "product"} />
              <Stat label="Visitors (90d)" value={`${f.visitors_90d}${f.known_visitors_90d ? ` · ${f.known_visitors_90d} identified` : ""}${f.forms_90d ? ` · ${f.forms_90d} form${f.forms_90d > 1 ? "s" : ""}` : ""}`} />
              <Stat label="Came from (first → latest)" value={f.first_channel ? `${f.first_channel} → ${f.last_channel ?? "—"}` : "—"} />
            </div>
            {(f.crm_checked_at || f.crm_lifecycle) && (
              <p className="text-xs text-muted-foreground">
                HubSpot: {f.crm_lifecycle ?? "no stage"} · {f.crm_open_deals ? `${f.crm_open_deals} open deal${f.crm_open_deals > 1 ? "s" : ""}` : "no open deal"} · last contacted {f.crm_last_contacted ? day(f.crm_last_contacted) : "never"}
              </p>
            )}
            {pages.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {pages.map(([cls, n]) => <Badge key={cls} variant={(HIGH_INTENT as readonly string[]).includes(cls) ? "success" : "outline"}>{PAGE_LABEL[cls] ?? cls} · {n}</Badge>)}
                <span className="ml-1 self-center text-xs text-muted-foreground">page views, last 30 days</span>
              </div>
            )}
            {recent.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>What</TableHead>
                    <TableHead>Page</TableHead>
                    <TableHead className="text-right">Time</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recent.map((e, i) => (
                    <TableRow key={i}>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{new Date(e.ts).toISOString().slice(0, 16).replace("T", " ")}</TableCell>
                      <TableCell className="text-xs">
                        {e.kind === "session" ? `${e.surface === "app" ? "App" : "Website"} session${e.channel ? ` · ${e.channel}` : ""}` : e.kind === "form" ? "Form submitted" : PAGE_LABEL[e.page_class] ?? e.page_class}
                      </TableCell>
                      <TableCell className="max-w-[18rem] truncate text-xs text-muted-foreground" title={e.path ?? ""}>{stripOwnHost(e.path ?? "") || "/"}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{e.seconds ? `${Math.round(Number(e.seconds))}s` : ""}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
