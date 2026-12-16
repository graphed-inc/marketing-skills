import type { Brief } from "@app/core/tam/brief";
import { companyName, companySite } from "@app/core/tam/company";
import type { ProofStory } from "@app/core/tam/proof";

import { CopyLine, EmailButton, LinkedInButton } from "@/components/outreach-actions";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { safeHref } from "@/lib/safe-href";

/** LinkedIn connection notes cap at 300 characters. */
const LINKEDIN_NOTE_MAX = 300;

/** Top of the account page: the opening line, and who to send it to. */
export function ReachOutCard({ brief, company, proof }: { brief: Brief; company: string | null; proof?: ProofStory | null }) {
  if (!brief.opener && brief.contacts.length === 0) return null;
  const subject = `${companyName()} for ${company ?? "your team"}`;
  const site = companySite().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  return (
    <Card className="border-primary/40 shadow-md">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Reach out</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {brief.opener && (
          <div className="rounded-lg border-2 border-primary/30 bg-primary/5 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Opening line · for LinkedIn or email</p>
            <p className="mt-2 text-lg leading-relaxed">{brief.opener}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <CopyLine text={brief.opener} label="Copy" />
              {brief.opener.length > LINKEDIN_NOTE_MAX && <span className="text-xs text-muted-foreground">Too long for a connection note; send as a message.</span>}
            </div>
          </div>
        )}

        {proof && (
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Proof to use</p>
            <p className="text-sm">
              {proof.line}{" "}
              <a href={safeHref(proof.url)} target="_blank" rel="noreferrer" className="text-muted-foreground underline-offset-2 hover:underline">{proof.caseStudy ? "Customer story" : site}</a>
            </p>
          </div>
        )}

        {brief.contacts.length > 0 && (
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Who to talk to</p>
            <ul className="flex flex-col divide-y rounded-lg border">
              {brief.contacts.map((c) => (
                <li key={c.name} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-sm">
                      <span className="font-medium">{c.name}</span>
                      {c.title ? <span className="text-muted-foreground">, {c.title}</span> : null}
                    </p>
                    {c.why ? <Badge variant="warning" className="mt-1">{c.why}</Badge> : null}
                    {c.email ? <p className="truncate text-xs text-muted-foreground">{c.email}</p> : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <LinkedInButton name={c.name} company={company} url={c.linkedin} />
                    {c.email ? <EmailButton email={c.email} subject={subject} line={c.opener ?? null} /> : null}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
