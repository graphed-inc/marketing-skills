import type { WhyNowTag } from "@app/core/tam/why-now";

import { Badge } from "@/components/ui/badge";

const VARIANT = { hot: "success", warm: "warning", info: "outline" } as const;

export function WhyNowBadges({ tags, max = 4 }: { tags: WhyNowTag[]; max?: number }) {
  if (!tags.length) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {tags.slice(0, max).map((t) => <Badge key={t.key} variant={VARIANT[t.tone]}>{t.label}</Badge>)}
      {tags.length > max && <span className="text-xs text-muted-foreground">+{tags.length - max}</span>}
    </div>
  );
}
