import { BRIEF_SECTIONS, type Brief } from "@app/core/tam/brief";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      <div className="text-sm">{children}</div>
    </div>
  );
}

export function BriefCard({ brief }: { brief: Brief }) {
  const line = (label: string) => brief.lines.find((l) => l.label === label)?.text;
  // The background sections: everything in BRIEF_SECTIONS before "Who to talk to" and "Opening line".
  const simple = BRIEF_SECTIONS.filter((s) => s !== "Who to talk to" && s !== "Opening line");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Background</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        {simple.map((t) => {
          const text = line(t);
          return text ? <Section key={t} title={t}>{text}</Section> : null;
        })}
      </CardContent>
    </Card>
  );
}
