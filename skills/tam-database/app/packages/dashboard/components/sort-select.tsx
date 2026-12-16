"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { Label } from "@/components/ui/label";
import { cn, selectClass } from "@/lib/utils";

const SORTS = [
  ["why_now", "Why now (strongest first)"],
  ["top", "Why now, best-fit size first"],
  ["revenue_desc", "Revenue ↓"],
  ["revenue_asc", "Revenue ↑"],
  ["store_newest", "Newest store"],
  ["name", "Name"],
  ["updated", "Recently updated"],
  ["last_visit", "Last site visit"],
  ["intent", "Website intent"],
  ["renewal_soonest", "Competitor renewal soonest"],
  ["hire_newest", "Newest key hire"],
  ["added_newest", "Newest to the TAM"],
  ["audience", "Followers vs sales"],
  ["li_impressions", "LinkedIn impressions (90 days)"],
] as const;

/** Sort control that sits on the results table; keeps the current filters and goes back to page 1. */
export function SortSelect({ value }: { value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="sort" className="text-xs text-muted-foreground">Sort</Label>
      <select
        id="sort"
        value={value}
        className={cn(selectClass, "w-44")}
        onChange={(e) => {
          const p = new URLSearchParams(searchParams.toString());
          p.set("sort", e.target.value);
          p.delete("page");
          router.push(`${pathname}?${p.toString()}`);
        }}
      >
        {SORTS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    </div>
  );
}
