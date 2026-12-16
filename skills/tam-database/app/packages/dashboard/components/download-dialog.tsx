"use client";

import { useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

const FORMATS = [
  ["primer", "Primer account upload", "merchant_name, domain_url, linkedin_url; cleaned bare domains, staging sites dropped"],
  ["sequence", "Sequence list (Smartlead / Instantly)", "One row per contact, with a why-now line"],
  ["linkedin", "LinkedIn company audience", "Campaign Manager company-list template (300+ rows)"],
  ["hubspot", "HubSpot company import", "Record ID updates existing companies"],
  ["full", "Full CSV", "Every column, with sources"],
] as const;
type Format = (typeof FORMATS)[number][0];

const MAX_ROWS = 25000;

/**
 * Download behind a check step, so it is obvious this is only a CSV download and nothing is pushed anywhere. The file only lands on the teammate's computer; nothing
 * is sent to a tool. `qs` = the filter query string.
 */
export function DownloadDialog({
  qs, play, count, defaultFormat = "sequence", label = "Download CSV", size = "default", viewHref,
}: { qs: string; play?: string; count?: number; defaultFormat?: Format; label?: string; size?: "default" | "sm"; viewHref?: string }) {
  const [format, setFormat] = useState<Format>(defaultFormat);
  const [checked, setChecked] = useState(false);
  const [open, setOpen] = useState(false);
  const href = `/export?${qs}${qs ? "&" : ""}format=${format}${play ? `&play=${play}` : ""}`;
  const rows = count === undefined ? null : Math.min(count, MAX_ROWS);

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setChecked(false); }}>
      <DialogTrigger asChild>
        <Button variant="outline" size={size}>
          <Download />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Download a CSV file</DialogTitle>
          <DialogDescription>
            This saves a file to your computer and nothing more. It isn&apos;t sent to LinkedIn, Smartlead, HubSpot or any other tool;
            you upload it yourself.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          {rows !== null && (
            <p>
              <span className="font-medium tabular-nums">{rows.toLocaleString()}</span> account{rows === 1 ? "" : "s"}
              {count! > MAX_ROWS && <span className="text-muted-foreground"> (first {MAX_ROWS.toLocaleString()} of {count!.toLocaleString()})</span>}
            </p>
          )}
          <RadioGroup value={format} onValueChange={(v) => setFormat(v as Format)} className="gap-2">
            {FORMATS.map(([value, name, hint]) => (
              <Label key={value} htmlFor={`fmt-${value}`} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal has-[[data-state=checked]]:border-primary">
                <RadioGroupItem value={value} id={`fmt-${value}`} className="mt-0.5" />
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium">{name}</span>
                  <span className="text-xs text-muted-foreground">{hint}</span>
                </span>
              </Label>
            ))}
          </RadioGroup>
          <Label htmlFor="dl-check" className="flex cursor-pointer items-start gap-3 font-normal leading-snug">
            <Checkbox id="dl-check" checked={checked} onCheckedChange={(v) => setChecked(v === true)} className="mt-0.5" />
            <span>
              I&apos;ve looked at these accounts and want them as a file.
              {viewHref && (
                <> <Link href={viewHref} className="underline underline-offset-2" onClick={() => setOpen(false)}>View accounts first</Link></>
              )}
            </span>
          </Label>
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          {checked ? (
            <Button asChild>
              <a href={href} onClick={() => setTimeout(() => setOpen(false), 300)}>
                <Download />
                Download CSV
              </a>
            </Button>
          ) : (
            <Button disabled>
              <Download />
              Download CSV
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
