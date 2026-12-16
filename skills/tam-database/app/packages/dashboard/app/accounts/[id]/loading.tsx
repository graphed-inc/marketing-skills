import { CardsSkeleton, PageSkeleton } from "@/components/page-skeletons";

export default function Loading() {
  return (
    <PageSkeleton title="Account">
      <CardsSkeleton cards={3} text="Loading the account…" />
    </PageSkeleton>
  );
}
