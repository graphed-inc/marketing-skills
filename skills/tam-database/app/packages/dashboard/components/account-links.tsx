import { hubspotRecordUrl } from "@app/core/tam/hubspot";
import { ArrowUpRight, Database, Globe, Instagram, Linkedin, Radar, type LucideIcon } from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { thousands } from "@/lib/format";
import { domainHref, safeHref } from "@/lib/safe-href";
import { cn } from "@/lib/utils";

/** Factors account profile id = base64("dom-" + base64("2-" + domain)). */
function factorsUrl(domain: string): string {
  const id = Buffer.from(`dom-${Buffer.from(`2-${domain}`).toString("base64")}`).toString("base64");
  return `https://app.factors.ai/profiles/accounts/${id}?group=$domains&view=birdview`;
}

function handle(url: string, re: RegExp): string {
  return re.exec(url)?.[1] ?? url.replace(/^https?:\/\/(www\.)?/, "");
}

interface LinkRow {
  label: string;
  icon: LucideIcon;
  href: string | null;
  detail: string;
}

export function AccountLinks({ account }: { account: { domain: string; linkedin_url: string | null; instagram_url: string | null; instagram_followers: string | null; crm_company_id: string | null; sig_website_visit: boolean | null } }) {
  const a = account;
  const rows: LinkRow[] = [
    { label: "Website", icon: Globe, href: domainHref(a.domain) ?? null, detail: a.domain },
    {
      label: "HubSpot",
      icon: Database,
      href: hubspotRecordUrl(a.crm_company_id),
      detail: a.crm_company_id ? `Company ${a.crm_company_id}` : "Not matched in HubSpot",
    },
    { label: "Factors", icon: Radar, href: factorsUrl(a.domain), detail: a.sig_website_visit ? "Visited our site" : "No recorded site visits" },
    { label: "LinkedIn", icon: Linkedin, href: safeHref(a.linkedin_url) ?? null, detail: a.linkedin_url ? handle(a.linkedin_url, /linkedin\.com\/company\/([^/?#]+)/i) : "Not found yet" },
    { label: "Instagram", icon: Instagram, href: safeHref(a.instagram_url) ?? null, detail: a.instagram_url ? `@${handle(a.instagram_url, /instagram\.com\/([^/?#]+)/i)}${a.instagram_followers !== null ? ` · ${thousands(a.instagram_followers)} followers` : ""}` : "Not found yet" },
  ];
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Links</CardTitle>
      </CardHeader>
      <CardContent className="p-2 pt-0">
        <ul className="flex flex-col">
          {rows.map((r) => {
            const body = (
              <>
                <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-muted/40", !r.href && "opacity-50")}>
                  <r.icon className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn("text-sm font-medium leading-tight", !r.href && "text-muted-foreground")}>{r.label}</span>
                  <span className="truncate text-xs text-muted-foreground">{r.detail}</span>
                </span>
                {r.href && <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />}
              </>
            );
            return (
              <li key={r.label}>
                {r.href ? (
                  <a href={r.href} target="_blank" rel="noreferrer" className="group flex items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-accent">
                    {body}
                  </a>
                ) : (
                  <div className="flex items-center gap-3 px-2 py-2">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
