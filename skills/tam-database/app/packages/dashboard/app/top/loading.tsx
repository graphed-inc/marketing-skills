import { PageSkeleton, TableSkeleton } from "@/components/page-skeletons";

export default function Loading() {
  return (
    <PageSkeleton title="Top accounts">
      <TableSkeleton rows={12} withChips text="Ranking unclaimed accounts…" />
    </PageSkeleton>
  );
}
