import { Loader2 } from "lucide-react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/** Says in words that the page is working, so a slow query never looks like a blank or frozen page. */
export function LoadingNote({ text = "Loading…" }: { text?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      {text}
    </div>
  );
}

export function TableSkeleton({ rows = 10, withChips = false, text }: { rows?: number; withChips?: boolean; text?: string }) {
  return (
    <div className="flex flex-col gap-4">
      <LoadingNote text={text ?? "Loading accounts…"} />
      {withChips && (
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-6 w-28" />)}
        </div>
      )}
      <Card>
        <CardHeader className="space-y-2 pb-3">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-72" />
        </CardHeader>
        <CardContent className="space-y-3">
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="flex items-center gap-4">
              <Skeleton className="h-4 w-6" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-3 w-32" />
              </div>
              <Skeleton className="hidden h-5 w-64 md:block" />
              <Skeleton className="h-4 w-10" />
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export function CardsSkeleton({ cards = 6, text }: { cards?: number; text?: string }) {
  return (
    <div className="flex flex-col gap-4">
      <LoadingNote text={text} />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: cards }, (_, i) => (
          <Card key={i}>
            <CardHeader className="space-y-2">
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
            </CardHeader>
            <CardContent className="space-y-2">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-8 w-32" />
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function PageSkeleton({ title, text, children }: { title: string; text?: string; children?: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <Skeleton className="h-4 w-full max-w-2xl" />
      </div>
      {children ?? <TableSkeleton text={text} />}
    </div>
  );
}
