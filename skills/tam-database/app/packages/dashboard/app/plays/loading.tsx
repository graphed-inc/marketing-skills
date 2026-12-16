import { CardsSkeleton, PageSkeleton } from "@/components/page-skeletons";

export default function Loading() {
  return (
    <PageSkeleton title="Plays">
      <CardsSkeleton cards={6} text="Counting every play…" />
    </PageSkeleton>
  );
}
