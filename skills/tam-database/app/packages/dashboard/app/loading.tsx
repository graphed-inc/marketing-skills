import { PageSkeleton } from "@/components/page-skeletons";

// Shown on any move to a new page until it has its data (Accounts is the root page; other routes have their own).
export default function Loading() {
  return <PageSkeleton title="Accounts" text="Loading accounts…" />;
}
