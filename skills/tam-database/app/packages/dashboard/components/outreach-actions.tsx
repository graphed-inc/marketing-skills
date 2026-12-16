"use client";

import { Check, Copy, Linkedin, Mail, Search } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { safeHref } from "@/lib/safe-href";

function linkedinSearchUrl(name: string, company: string | null): string {
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent([name, company].filter(Boolean).join(" "))}`;
}

/** Opens the person's LinkedIn profile; without a profile URL, a LinkedIn people search for name + company. */
export function LinkedInButton({ name, company, url: raw }: { name: string; company: string | null; url: string | null }) {
  const url = safeHref(raw) ?? null;
  return (
    <Button asChild variant={url ? "linkedin" : "outline"} size="sm">
      <a href={url ?? linkedinSearchUrl(name, company)} target="_blank" rel="noreferrer">
        {url ? <Linkedin /> : <Search />}
        {url ? "LinkedIn" : "Find on LinkedIn"}
      </a>
    </Button>
  );
}

/** Opens an email draft with the opening line as the first line. */
export function EmailButton({ email, subject, line }: { email: string; subject: string; line: string | null }) {
  const href = `mailto:${email}?subject=${encodeURIComponent(subject)}${line ? `&body=${encodeURIComponent(`${line}\n\n`)}` : ""}`;
  return (
    <Button asChild variant="outline" size="sm">
      <a href={href}>
        <Mail />
        Email
      </a>
    </Button>
  );
}

export function CopyLine({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => undefined);
      }}
    >
      {done ? <Check /> : <Copy />}
      {done ? "Copied" : label}
    </Button>
  );
}
